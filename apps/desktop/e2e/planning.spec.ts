import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, signupViaApi, watchErrors } from "./support.js";

/* T4.1 étape 1 — dirigeant : horaires et règles, agenda Google (simulé) lu, créneau libre → chantier, flux publié. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T4.1";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });
const GOOGLE = "https://calendar.google.com/calendar/ical/paul%40exemple.fr/private-0123456789abcdef0123456789abcdef/basic.ics";

test("horaires réglés, agenda lu (« Occupé »), créneau libre → chantier à l'heure, flux publié lisible ; salarié refusé", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  await page.reload();

  await page.getByRole("button", { name: "Mon planning" }).click();
  await expect(page.getByRole("heading", { name: "Mon planning" })).toBeVisible();
  await expect(page.getByText("Indiquez vos jours et vos heures de travail pour voir vos créneaux libres.")).toBeVisible();
  await page.getByRole("button", { name: "Régler mes horaires" }).click();

  // Horaires : tous les jours de 7 h à 21 h (le test ne dépend pas du jour où il tourne), marge 1 h, le jour même.
  await expect(page.getByRole("heading", { name: "Réglages du planning" })).toBeVisible();
  for (const d of ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"]) await page.getByRole("checkbox", { name: d }).check();
  await page.getByLabel("Début", { exact: true }).fill("07:00");
  await page.getByLabel("Fin", { exact: true }).fill("21:00");
  await page.getByLabel("Marge entre deux rendez-vous (trajet, rangement)").selectOption({ label: "1 h" });
  await page.getByLabel("Délai avant un nouveau rendez-vous").selectOption({ label: "Le jour même" });
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Réglages enregistrés.")).toBeVisible();

  // Agenda Google (simulé) : refus calme d'une adresse étrangère, puis ajout et lecture.
  await page.getByLabel("Adresse secrète de votre agenda").fill("https://exemple.fr/agenda.ics");
  await page.getByRole("button", { name: "Ajouter l'agenda" }).click();
  await expect(page.getByText(/n'est pas une adresse d'agenda Google ou Outlook/)).toBeVisible();
  await page.getByLabel("Adresse secrète de votre agenda").fill(GOOGLE);
  await page.getByRole("button", { name: "Ajouter l'agenda" }).click();
  await expect(page.getByText(/Agenda ajouté/)).toBeVisible();
  await expect(page.getByText(/Agenda Google · lu (à l'instant|il y a)/)).toBeVisible({ timeout: 20_000 });
  expect(await page.locator("main").innerText()).not.toMatch(/private-|calendar\.google/);
  await page.getByText("Où trouver cette adresse ?").click();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  await expect(page.getByRole("checkbox", { name: "Afficher le titre du chantier dans mon agenda" })).not.toBeChecked();
  await shot(page, "desktop-01-reglages");

  // Semaine : rendez-vous simulé demain 10 h – 11 h (heure de Paris) → « Occupé ».
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Mon planning" })).toBeVisible();
  const occupied = page.locator("p").filter({ hasText: /^Occupé\s*10 h 00 – 11 h 00$/ });
  if (!(await occupied.isVisible().catch(() => false))) await page.getByRole("button", { name: "Semaine suivante →" }).click();
  await expect(occupied).toBeVisible();
  await page.getByRole("button", { name: "← Semaine précédente" }).click().catch(() => undefined);
  await page.reload();
  await page.getByRole("button", { name: "Mon planning" }).click();
  const next = page.getByText(/^Prochain créneau libre : /);
  await expect(next).toBeVisible();
  const before = await next.innerText();
  await shot(page, "desktop-02-semaine");

  // Créneau libre touché → « Nouveau chantier » prérempli à cette heure ; il apparaît dans la semaine.
  const slot = page.getByRole("button", { name: /^Libre de / }).first();
  const start = /^Libre de (\d+) h (\d\d)/.exec((await slot.getAttribute("aria-label"))!)!;
  await slot.click();
  await expect(page.getByRole("heading", { name: "Nouveau chantier" })).toBeVisible();
  await expect(page.getByLabel("Heure (facultative)")).toHaveValue(`${start[1]!.padStart(2, "0")}:${start[2]}`);
  await expect(page.getByLabel("Durée")).toHaveValue("60");
  await page.getByLabel("Titre").fill("Cuisine Martin");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText(/· \d+ h \d\d \(1 h\)/)).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Mon planning" }).click();
  await expect(page.getByRole("button", { name: new RegExp(`${start[1]} h ${start[2]} – .*Cuisine Martin`) })).toBeVisible();
  await expect(next).not.toHaveText(before);
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-03-semaine-chantier");

  // Flux publié : lien privé à coller dans l'agenda ; le contenu montre « Chantier · Timbak », pas le titre.
  const feed = (await (await request.get(`${API}/agenda/feed`, { headers })).json()) as { url: string };
  const ics = await (await request.get(feed.url)).text();
  expect(ics).toContain("SUMMARY:Chantier · Timbak");
  expect(ics).not.toContain("Cuisine Martin");

  // Salarié : aucune route du planning.
  const field = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Karim" } })).json()) as { code: string };
  const fieldToken = ((await (await request.post(`${API}/auth/pair`, { data: { code: field.code } })).json()) as { token: string }).token;
  for (const u of ["/planning/week?start=2026-12-14", "/planning/settings", "/planning/calendars", "/agenda/feed"]) {
    expect((await request.get(`${API}${u}`, { headers: { authorization: `Bearer ${fieldToken}` } })).status()).toBe(403);
  }
  // Seule erreur attendue : le refus (400) de l'adresse étrangère, voulu plus haut.
  expect(errors.filter((e) => !e.includes("status of 400"))).toEqual([]);
  expect(errors.filter((e) => e.includes("status of 400"))).toHaveLength(1);
});
