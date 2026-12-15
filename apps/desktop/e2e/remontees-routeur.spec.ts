import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, signedQuoteViaApi, signupViaApi, watchErrors } from "./support.js";

/*
 * T3.2 étape 2 — le salarié envoie des vocaux ; le dirigeant lit ce qu'il a dit et valide une carte (rien n'est fait seul).
 * Le faux de développement choisit le texte d'après une marque dans le son (« TIMBAK:termine », « TIMBAK:devis »…).
 */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T3.2-etape2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });
const vocal = (marker: string) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(`TIMBAK:${marker} `, "latin1"), Buffer.alloc(200, 1)]);
const NO_JARGON = /\b(transcription|transcrire|intention|routeur|LLM|IA|STATUT|OPPORTUNITE|RESSOURCE|PREUVE)\b/;

function purgeVocals(adminEmail: string, missionId: string): { aged: number; purged: number } {
  const out = execFileSync("pnpm", ["--filter", "@timbak/api", "--silent", "dev:purge-vocaux", "--", "--email", adminEmail, "--mission", missionId], {
    encoding: "utf8",
    env: { ...process.env, TIMBAK_DEV_SCRIPTS: "1", DATABASE_URL: process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak" },
  });
  return JSON.parse(out.trim().split("\n").at(-1)!) as { aged: number; purged: number };
}

test("vocal → ce qu'a dit Karim + carte → [Marquer terminé] après 5 s → « Préparer la facture » ; devis prérempli ; échec ; purge 90 j", async ({ page, request }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  const email = await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  const q = await signedQuoteViaApi(page, request, { clientEmail: null });
  expect((await request.post(`${API}/quotes/${q.id}/accept`, { headers })).ok()).toBe(true);
  const field = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Karim Hoarau" } })).json()) as { code: string };
  const fieldToken = ((await (await request.post(`${API}/auth/pair`, { data: { code: field.code } })).json()) as { token: string }).token;
  const fieldHeaders = { authorization: `Bearer ${fieldToken}` };
  const karim = ((await (await request.get(`${API}/me`, { headers: fieldHeaders })).json()) as { user: { id: string } }).user.id;

  const draft = (await (await request.get(`${API}/quotes/${q.id}/mission-draft`, { headers })).json()) as Record<string, unknown>;
  const created = await request.post(`${API}/missions`, { headers, data: { ...draft, assignees: [karim] } });
  expect(created.status()).toBe(201);
  const missionId = ((await created.json()) as { id: string }).id;
  expect((await request.post(`${API}/missions/${missionId}/status`, { headers, data: { to: "COMMENCEE" } })).ok()).toBe(true);

  // Le salarié envoie trois vocaux (par l'API, comme son téléphone).
  const send = (marker: string, at: string) =>
    request.post(`${API}/missions/${missionId}/reports`, {
      headers: { ...fieldHeaders, "content-type": "audio/webm;codecs=opus", "x-report-id": crypto.randomUUID(), "x-captured-at": at, "x-duration-ms": "6000" },
      data: vocal(marker),
    });
  const t0 = Date.now();
  expect((await send("echec", new Date(t0 - 120_000).toISOString())).status()).toBe(201);
  expect((await send("devis", new Date(t0 - 60_000).toISOString())).status()).toBe(201);
  expect((await send("termine", new Date(t0).toISOString())).status()).toBe(201);
  // Le salarié ne voit jamais le fil, ni les textes ni les cartes.
  expect((await request.get(`${API}/missions/${missionId}/reports`, { headers: fieldHeaders })).status()).toBe(403);

  // Liste : mention ambre « À regarder », sans chiffre, une fois les vocaux rangés.
  await page.reload();
  await page.getByRole("button", { name: "Mes chantiers" }).click();
  const row = page.getByRole("button", { name: /Mme Payet/ });
  await expect(async () => {
    await page.getByRole("tab", { name: "Terminés" }).click();
    await page.getByRole("tab", { name: "En cours" }).click();
    await expect(row.getByText("À regarder", { exact: true })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60_000 });
  await shot(page, "desktop-01-liste-a-regarder");

  await row.click();
  const feed = page.getByRole("region", { name: "Remontées" });
  const cards = feed.getByRole("group", { name: "À valider" });
  await expect(cards).toHaveCount(2, { timeout: 60_000 });
  await expect(feed.getByText("Ce qu'a dit Karim :").first()).toBeVisible();
  await expect(feed.getByText("Le chantier est terminé, tout est propre.", { exact: true })).toBeVisible();
  const statusCard = cards.filter({ hasText: "« Le chantier est terminé, tout est propre. »" });
  await expect(statusCard.getByText("d'après le vocal de Karim")).toBeVisible();
  await expect(feed.getByText("Impossible de mettre ce vocal par écrit. Vous pouvez toujours l'écouter.")).toBeVisible();
  const main = await page.locator("main").innerText();
  expect(main).not.toMatch(FORBIDDEN_WORDS);
  expect(main).not.toMatch(NO_JARGON);
  expect(main).not.toMatch(/€/);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-02-fiche-cartes");

  // [Réessayer] une seule fois : le bouton disparaît, l'attente s'affiche, puis l'échec revient sans bouton.
  await feed.getByRole("button", { name: "Réessayer" }).click();
  await expect(feed.getByRole("button", { name: "Réessayer" })).toHaveCount(0);
  await expect(feed.getByText("Impossible de mettre ce vocal par écrit. Vous pouvez toujours l'écouter.")).toBeVisible({ timeout: 30_000 });
  await expect(feed.getByRole("button", { name: "Réessayer" })).toHaveCount(0);

  // Carte « Statut » : [Annuler] pendant les 5 s → rien n'est enregistré, la carte revient.
  const missionStatus = async () => ((await (await request.get(`${API}/missions/${missionId}`, { headers })).json()) as { status: string }).status;
  await statusCard.getByRole("button", { name: "Marquer terminé" }).click();
  await expect(page.getByText("« Terminé » programmé", { exact: true })).toBeVisible();
  await shot(page, "desktop-03-bandeau-annuler");
  await page.getByRole("button", { name: /Annuler \(\d s\)/ }).click();
  await page.waitForTimeout(6000);
  expect(await missionStatus()).toBe("COMMENCEE");
  await expect(statusCard).toBeVisible();

  // Quitter la fiche pendant les 5 s n'annule rien : le changement part quand même.
  await statusCard.getByRole("button", { name: "Marquer terminé" }).click();
  expect(await missionStatus()).toBe("COMMENCEE");
  await page.getByRole("button", { name: "Retour à mes chantiers" }).click();
  await expect.poll(missionStatus, { timeout: 10_000 }).toBe("TERMINEE");
  await page.getByRole("tab", { name: "Terminés" }).click();
  await page.getByRole("button", { name: /Mme Payet/ }).click();
  await expect(page.getByText("Terminé", { exact: true })).toBeVisible();
  await expect(cards).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Préparer la facture" })).toBeVisible();
  // Suivi T3.2 (Nicolas, 15/12) : « Préparer la facture » est l'action principale, « Rouvrir » passe en secondaire.
  await expect(page.getByRole("button", { name: "Préparer la facture" })).toHaveAttribute("data-variant", "primary");
  await expect(page.getByRole("button", { name: "Rouvrir" })).toHaveAttribute("data-variant", "secondary");
  await shot(page, "desktop-04-termine-facture");

  // Carte « Opportunité » : la dictée s'ouvre préremplie (rien n'est créé avant « Préparer le brouillon »).
  await cards.getByRole("button", { name: "Préparer un devis" }).click();
  await expect(page.getByRole("heading", { name: "Dicter un devis" })).toBeVisible();
  await expect(page.locator("textarea")).toHaveValue("Pour Mme Payet : Le client demande aussi un devis pour la terrasse.");
  await shot(page, "desktop-05-devis-prerempli");
  // « Retour » sans brouillon : la carte reste à valider (suivi T3.2).
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Mme Payet" })).toBeVisible();
  await expect(cards).toHaveCount(1);
  // Brouillon réellement créé depuis la dictée : la carte disparaît.
  await cards.getByRole("button", { name: "Préparer un devis" }).click();
  await page.getByRole("button", { name: "Préparer le brouillon" }).click();
  await expect(page.getByText("Brouillon préparé depuis votre dictée.", { exact: false })).toBeVisible();
  await page.goto("/");
  await page.getByRole("button", { name: "Mes chantiers" }).click();
  await page.getByRole("tab", { name: "Terminés" }).click();
  await page.getByRole("button", { name: /Mme Payet/ }).click();
  await expect(cards).toHaveCount(0);

  // Purge à 90 jours : le son est effacé, le texte reste. Les sons de la fiche finissent de charger avant (sinon une
  // lecture partie avant la purge peut revenir en 410 et salir la console).
  await page.waitForLoadState("networkidle");
  expect(purgeVocals(email, missionId)).toMatchObject({ aged: 2, purged: 2 });
  await page.reload();
  await page.getByRole("button", { name: "Mes chantiers" }).click();
  await page.getByRole("tab", { name: "Terminés" }).click();
  await page.getByRole("button", { name: /Mme Payet/ }).click();
  await expect(feed.getByText("Vocal effacé (90 jours), texte gardé")).toHaveCount(2);
  await expect(feed.getByText("Le chantier est terminé, tout est propre.", { exact: true })).toBeVisible();
  await expect(feed.getByLabel("Vocal de Karim Hoarau")).toHaveCount(1); // le vocal en échec n'est jamais purgé
  await shot(page, "desktop-06-purge");
  expect(errors).toEqual([]);
});
