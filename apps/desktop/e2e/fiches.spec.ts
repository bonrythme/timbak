import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkContrast, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, sentInvoicesViaApi, signedQuoteViaApi, signupViaApi, watchErrors } from "./support.js";

/* T4.4 PR 4b (ADR-050) — fiches en 2 colonnes sur ordinateur large, une colonne sous 1024 px ; lecteur vocal ; photos. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T4.4-4b";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/fiches-${name}.png` });
const fakeWebm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(200, 1)]);

/** Gabarit large : un seul bouton principal, dans l'en-tête ; l'inspecteur (340 px) à droite du contenu. */
async function expectTwoColumns(page: Page, primaries = 1) {
  const header = page.locator("[data-page-header]");
  await expect(header).toBeVisible();
  await expect(page.locator("[data-page-aside]")).toBeVisible(); // la fiche est chargée (une liste n'a pas d'inspecteur)
  await expect(page.locator("main [data-variant='primary']")).toHaveCount(primaries);
  await expect(header.locator("[data-variant='primary']")).toHaveCount(primaries);
  const main = (await page.locator("[data-page-main]").boundingBox())!;
  const aside = (await page.locator("[data-page-aside]").boundingBox())!;
  expect(Math.abs(aside.width - 340)).toBeLessThanOrEqual(1);
  expect(aside.x).toBeGreaterThanOrEqual(main.x + main.width);
  if (primaries === 0) return;
  // Le bouton principal est en haut à droite de l'en-tête.
  const primary = (await header.locator("[data-variant='primary']").boundingBox())!;
  const head = (await header.boundingBox())!;
  expect(primary.y).toBeLessThan(head.y + head.height);
  expect(primary.x).toBeGreaterThan(head.x + head.width / 2);
}

/** Fenêtre étroite : une colonne, l'inspecteur sous le contenu, le bouton principal en bas. */
async function expectOneColumn(page: Page) {
  await expect(page.locator("[data-page-header]")).toHaveCount(0);
  await expect(page.locator("main [data-variant='primary']")).toHaveCount(1);
  const aside = (await page.locator("[data-page-aside]").boundingBox())!;
  const primary = (await page.locator("main [data-variant='primary']").boundingBox())!;
  const title = (await page.locator("main h1").boundingBox())!;
  expect(aside.y).toBeGreaterThan(title.y);
  expect(primary.y).toBeGreaterThan(aside.y);
}

test("fiche mission : 2 colonnes, lecteur vocal (lecture, pause, flèches, repli), grille de photos ; une colonne sous 1024 px", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  const q = await signedQuoteViaApi(page, request, { clientEmail: null });
  expect((await request.post(`${API}/quotes/${q.id}/accept`, { headers })).ok()).toBe(true);
  const field = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Karim" } })).json()) as { code: string };
  const fieldToken = ((await (await request.post(`${API}/auth/pair`, { data: { code: field.code } })).json()) as { token: string }).token;
  await page.reload();
  await page.getByRole("button", { name: "Mes devis" }).first().click();
  await page.getByRole("button", { name: new RegExp(q.number) }).click();
  await page.getByRole("button", { name: "Créer le chantier" }).click();
  await page.getByRole("checkbox", { name: "Karim" }).click();
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("À faire", { exact: true })).toBeVisible();

  const missionId = ((await (await request.get(`${API}/field/missions`, { headers: { authorization: `Bearer ${fieldToken}` } })).json()) as { id: string }[])[0]!.id;
  const send = (body: Buffer, type: string, extra: Record<string, string> = {}) =>
    request.post(`${API}/missions/${missionId}/reports`, { headers: { authorization: `Bearer ${fieldToken}`, "content-type": type, "x-report-id": crypto.randomUUID(), "x-captured-at": new Date().toISOString(), ...extra }, data: body });
  // 3 vraies photos (dessinées dans la page) et un vrai vocal de 3 s (micro simulé), plus un vocal illisible.
  for (const color of ["#4a7", "#a74", "#47a"]) {
    const photo = await page.evaluate((c) => {
      const cv = document.createElement("canvas");
      cv.width = 800;
      cv.height = 600;
      const g = cv.getContext("2d")!;
      g.fillStyle = c;
      g.fillRect(0, 0, 800, 600);
      g.fillStyle = "#eee";
      g.fillRect(120, 120, 560, 360);
      return cv.toDataURL("image/jpeg", 0.8).split(",")[1]!;
    }, color);
    expect((await send(Buffer.from(photo, "base64"), "image/jpeg")).status()).toBe(201);
  }
  const recorded = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const rec = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start();
    await new Promise((r) => setTimeout(r, 3_000));
    rec.stop();
    await done;
    stream.getTracks().forEach((t) => t.stop());
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  });
  expect((await send(Buffer.from(recorded, "base64"), "audio/webm;codecs=opus", { "x-duration-ms": "3000" })).status()).toBe(201);
  expect((await send(fakeWebm, "audio/webm;codecs=opus", { "x-duration-ms": "35000" })).status()).toBe(201);

  await page.reload();
  await page.getByRole("button", { name: "Mes chantiers" }).first().click();
  await page.getByRole("button", { name: /Mme Payet/ }).click();
  const feed = page.getByRole("region", { name: "Remontées" });
  await expect(feed.getByRole("img", { name: "Photo de Karim" })).toHaveCount(3);
  await expect(page.getByRole("heading", { level: 1, name: "Mme Payet" })).toBeVisible();
  await expectTwoColumns(page);
  await expect(page.locator("[data-page-header]").getByRole("button", { name: "Marquer commencé" })).toBeVisible();

  // Photos : 3 par ligne, format 4/3.
  const boxes = await Promise.all((await feed.locator("li[data-report='PHOTO'] img").all()).map((i) => i.boundingBox()));
  expect(new Set(boxes.map((b) => Math.round(b!.y))).size).toBe(1);
  for (const b of boxes) expect(Math.abs(b!.width / b!.height - 4 / 3)).toBeLessThan(0.02);

  // Lecteurs : le vrai vocal montre son onde, l'illisible une simple barre (sans erreur).
  const players = feed.getByRole("slider", { name: "Vocal de Karim" });
  await expect(players).toHaveCount(2);
  const real = feed.locator("li[data-report='VOCAL']").filter({ has: page.locator("[data-voice='onde']") });
  await expect(real).toHaveCount(1, { timeout: 15_000 });
  await expect(feed.locator("[data-voice='barre']")).toHaveCount(1);
  await expect(real.getByText("0:00 / 0:03")).toBeVisible();
  await expect(feed.getByText("0:00 / 0:35")).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await checkContrast(page)).toEqual([]);
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  await shot(page, "01-mission-2-colonnes");

  await real.getByRole("button", { name: "Écouter" }).click();
  await expect(real.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect.poll(async () => Number(await real.getByRole("slider").getAttribute("aria-valuenow")), { timeout: 10_000 }).toBeGreaterThan(0);
  await real.getByRole("button", { name: "Pause" }).click();
  await expect(real.getByRole("button", { name: "Écouter" })).toBeVisible();
  const paused = await real.getByRole("slider").getAttribute("aria-valuetext");
  await page.waitForTimeout(600);
  expect(await real.getByRole("slider").getAttribute("aria-valuetext")).toBe(paused);
  const audioTime = () => real.locator("audio").evaluate((a: HTMLAudioElement) => a.currentTime);
  await real.getByRole("slider").focus();
  await page.keyboard.press("End");
  await expect(real.getByRole("slider")).toHaveAttribute("aria-valuenow", "3");
  await page.keyboard.press("Home");
  await expect(real.getByRole("slider")).toHaveAttribute("aria-valuenow", "0");
  expect(await audioTime()).toBe(0);
  await page.keyboard.press("ArrowLeft"); // borné à 0
  await expect(real.getByRole("slider")).toHaveAttribute("aria-valuenow", "0");
  await page.keyboard.press("ArrowRight");
  await expect(real.getByRole("slider")).toHaveAttribute("aria-valuenow", "3"); // +5 s, borné à la durée
  // Le fichier enregistré peut durer quelques millièmes de moins que la durée notée (3 000 ms) : fin à 0:02 ou 0:03.
  await expect(real.getByRole("slider")).toHaveAttribute("aria-valuetext", /^0:0[23] sur 0:03$/);
  expect(await audioTime()).toBeGreaterThan(2.5); // la lecture a vraiment bougé, pas seulement le compteur
  await page.keyboard.press("Home");

  // Une photo agrandie prend toute la largeur.
  await feed.getByRole("button", { name: "Agrandir la photo" }).first().click();
  await expect(feed.getByRole("button", { name: "Réduire la photo" })).toBeVisible();
  const wide = (await feed.locator("li[data-report='PHOTO']").first().boundingBox())!;
  const feedBox = (await feed.locator("ul").first().boundingBox())!;
  expect(wide.width).toBeGreaterThan(feedBox.width * 0.9);
  await shot(page, "02-mission-photo-agrandie");

  // Fenêtre la plus étroite de l'application (1024 px) : photos jamais écrasées, rien ne déborde.
  await feed.getByRole("button", { name: "Réduire la photo" }).click();
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(page.locator("[data-page-aside]")).toBeVisible();
  for (const b of await Promise.all((await feed.locator("li[data-report='PHOTO']").all()).map((l) => l.boundingBox()))) expect(b!.width).toBeGreaterThanOrEqual(170);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "02b-mission-1024");

  // Sous 1024 px : une colonne, bouton principal en bas ; l'écran n'est pas remonté (le curseur garde le focus).
  await real.getByRole("slider").focus();
  await page.setViewportSize({ width: 900, height: 800 });
  await expectOneColumn(page);
  await expect(real.getByRole("slider")).toBeFocused();
  await expect(feed.getByRole("slider", { name: "Vocal de Karim" })).toHaveCount(2);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await page.screenshot({ path: `${CAPTURES}/fiches-03-mission-une-colonne.png`, fullPage: true });
  expect(errors).toEqual([]);
});

test("fiches devis, facture et client : bouton principal en haut à droite, inspecteur à droite ; listes avec leur bouton en haut", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signupViaApi(page, request, "Lucie");
  await finishOnboardingViaApi(page, request);
  const { invoices } = await sentInvoicesViaApi(page, request, [{ name: "Garage Rivière", email: `riviere-${crypto.randomUUID().slice(0, 8)}@exemple.fr` }]);
  const q = await signedQuoteViaApi(page, request, { clientEmail: null });
  await page.reload();

  // Liste des devis : [Nouveau devis] en haut à droite.
  await page.getByRole("button", { name: "Mes devis" }).first().click();
  await expect(page.locator("[data-page-header]").getByRole("button", { name: "Nouveau devis" })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(q.number) }).click();
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(q.number) })).toBeVisible();
  await expectTwoColumns(page);
  expect(await checkContrast(page)).toEqual([]);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "04-devis-signe");

  await page.getByRole("button", { name: "Mes factures" }).first().click();
  await expect(page.locator("[data-page-header]").getByRole("button", { name: /Nouvelle facture/ })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(invoices[0]!.number) }).click();
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(invoices[0]!.number) })).toBeVisible();
  // Le bouton déjà principal de la fiche (« Envoyer au client ») monte dans l'en-tête ; « Le client a payé » reste secondaire.
  await expectTwoColumns(page);
  await expect(page.locator("[data-page-header]").getByRole("button", { name: "Envoyer au client" })).toBeVisible();
  await expect(page.locator("[data-page-main]").getByRole("button", { name: "Le client a payé" })).toBeVisible();
  // La confirmation s'ouvre à l'écran, en tête du contenu.
  await page.getByRole("button", { name: "Corriger cette facture" }).click();
  await expect(page.getByRole("region", { name: "Confirmation" })).toBeInViewport();
  await page.getByRole("region", { name: "Confirmation" }).getByRole("button", { name: "Non" }).click();
  await expect(page.getByRole("region", { name: "Confirmation" })).toHaveCount(0);
  expect(await checkContrast(page)).toEqual([]);
  await shot(page, "05-facture");

  await page.getByRole("button", { name: "Mes clients" }).first().click();
  await expect(page.locator("[data-page-header]").getByRole("button", { name: "Nouveau client" })).toBeVisible();
  await page.getByRole("button", { name: /Garage Rivière/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Garage Rivière" })).toBeVisible();
  await expectTwoColumns(page);
  await expect(page.locator("[data-page-header]").getByRole("button", { name: "Nouveau devis" })).toBeVisible();
  expect(await checkContrast(page)).toEqual([]);
  await shot(page, "06-client");

  await page.setViewportSize({ width: 900, height: 800 });
  await expectOneColumn(page);
  // En une colonne, la confirmation d'archivage s'ouvre juste au-dessus des boutons, à l'écran.
  await page.getByRole("button", { name: "Archiver ce client" }).click();
  await expect(page.getByRole("alertdialog")).toBeInViewport();
  await page.screenshot({ path: `${CAPTURES}/fiches-07-client-une-colonne-confirmation.png` });
  expect(errors).toEqual([]);
});
