import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkContrast, checkReadable, createFieldUserViaApi, finishOnboardingViaApi, FORBIDDEN_WORDS, ownAddress, randomSiret, signedQuoteViaApi, signupViaApi, watchErrors } from "./support.js";

/* T4.4 (ADR-050) — barre latérale du dirigeant sur ordinateur, palette Ctrl+K, écran Réglages. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T4.4";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/shell-${name}.png` });

const nav = (page: Page) => page.getByRole("navigation", { name: "Navigation principale" });
const sidebar = (page: Page) => page.locator("aside");

async function headersOf(page: Page) {
  return { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
}

/** Dirigeant prêt (parcours fini), métier « Chantier », une mission « Salle de bain Martin ». */
async function ready(page: Page, request: APIRequestContext, name = "Nora") {
  await signupViaApi(page, request, name);
  await finishOnboardingViaApi(page, request);
  const headers = await headersOf(page);
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  const m = await request.post(`${API}/missions`, { headers, data: { title: "Salle de bain Martin", place: "12 rue des Lilas, 69001 Lyon", contactName: null, contactPhone: null, steps: [], instructions: null, assignees: [] } });
  expect(m.status()).toBe(201);
  await page.reload();
  await expect(page.getByRole("heading", { name: `Bonjour ${name}` })).toBeVisible();
}

test("barre latérale : logo, entreprise, groupes, aucune pastille à chiffre, lisible et contrastée", async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await ready(page, request);

  await expect(sidebar(page).locator("[data-brand='logo']")).toBeVisible();
  const me = (await (await request.get(`${API}/me`, { headers: await headersOf(page) })).json()) as { organization: { name: string } };
  await expect(sidebar(page).getByText(me.organization.name, { exact: true })).toBeVisible();
  for (const g of ["Quotidien", "Commercial", "Gestion et pièces"]) await expect(nav(page).getByRole("region", { name: g })).toBeVisible();
  await expect(nav(page).getByRole("button", { name: "Mes chantiers" })).toBeVisible();
  await expect(nav(page).getByRole("button", { name: "Accueil" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: "Réglages" })).toBeVisible();
  // Aucune pastille ni chiffre dans la barre.
  expect(await sidebar(page).locator("nav, ul").evaluateAll((els) => els.map((e) => e.textContent ?? "").join(" "))).not.toMatch(/\d/);
  // L'accueil garde sa ligne et ses cartes, sans les boutons de navigation ni le champ de recherche (dans la barre).
  await expect(page.getByRole("main").getByRole("button", { name: "Mes devis" })).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Chercher" })).toHaveCount(0);
  expect(await page.locator("aside").evaluate((e) => e.getBoundingClientRect().width)).toBe(252);
  await shot(page, "01-accueil");

  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await checkContrast(page)).toEqual([]);
  expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN_WORDS);

  // Navigation : l'entrée s'allume, l'écran s'affiche à droite.
  await nav(page).getByRole("button", { name: "Mes devis" }).click();
  await expect(page.getByRole("heading", { name: "Mes devis" })).toBeVisible();
  await expect(nav(page).getByRole("button", { name: "Mes devis" })).toHaveAttribute("aria-current", "page");
  expect(errors).toEqual([]);
});

test("palette Ctrl+K : actions au clavier, Échap, clic à côté, recherche à partir de 2 caractères", async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await ready(page, request, "Ilan");
  const searches: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/search?")) searches.push(r.url());
  });

  const dialog = page.getByRole("dialog", { name: "Rechercher ou aller à" });
  await page.keyboard.press("Control+k");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await shot(page, "02-palette");
  expect(await checkContrast(page, 4.5, "[role='dialog']")).toEqual([]);
  // Tab et Maj+Tab restent dans la fenêtre ; Échap ferme toujours.
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("combobox")).toBeFocused();
  // Quinze flèches vers le bas : l'option choisie reste visible dans la liste qui défile.
  for (let i = 0; i < 15; i++) await page.keyboard.press("ArrowDown");
  await expect(dialog.locator("[role='option'][aria-selected='true']")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // Clic à côté : fermée.
  await page.getByRole("button", { name: /Aller à un écran ou chercher/ }).click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(5, 700);
  await expect(dialog).toHaveCount(0);

  // « fac » + Entrée : Mes factures.
  await page.keyboard.press("Control+k");
  await dialog.getByRole("combobox").fill("fac");
  await expect(dialog.getByRole("option").first()).toHaveText("Mes factures");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Mes factures" })).toBeVisible();

  // Un seul caractère : aucune recherche ; « Martin » : la mission, ouverte par Entrée.
  await page.keyboard.press("Control+k");
  await dialog.getByRole("combobox").fill("a");
  await page.waitForTimeout(600);
  expect(searches).toEqual([]);
  await dialog.getByRole("combobox").fill("Martin");
  const found = dialog.getByRole("option", { name: /Salle de bain Martin/ });
  await expect(found).toBeVisible();
  await shot(page, "03-palette-resultats");
  await found.click();
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();

  // Retour jamais détourné : après une pièce ouverte depuis la recherche, la barre mène où on clique.
  await nav(page).getByRole("button", { name: "Mes chantiers" }).click();
  await expect(page.getByRole("heading", { name: "Mes chantiers" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("Ctrl+K dans un champ en cours de saisie, fenêtre rétrécie puis agrandie : le texte reste intact", async ({ page, request }) => {
  test.setTimeout(60_000);
  await ready(page, request, "Lou");
  await nav(page).getByRole("button", { name: "Mes clients" }).click();
  await page.getByRole("button", { name: "Nouveau client" }).first().click();
  const field = page.getByLabel("Nom", { exact: false }).first();
  await field.fill("Garage Rivière");
  await field.press("Control+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue("Garage Rivière");
  await expect(field).toBeFocused();
  // Passer sous 1024 px puis revenir ne remonte pas l'écran : la saisie est toujours là.
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(page.locator("aside")).toHaveCount(0);
  await expect(field).toHaveValue("Garage Rivière");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(nav(page)).toBeVisible();
  await expect(field).toHaveValue("Garage Rivière");
});

test("fenêtre étroite : pas de barre, la navigation de l'accueil revient ; fenêtre basse : le pied reste visible", async ({ page, request }) => {
  test.setTimeout(60_000);
  await ready(page, request, "Eva");
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(page.locator("aside")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Mes devis" })).toBeVisible();
  await shot(page, "06-fenetre-etroite");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 700 });
  await expect(nav(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Me déconnecter" })).toBeInViewport();
  await expect(page.getByRole("button", { name: "Mon équipe" })).toBeInViewport();
  // La zone centrale défile : chaque entrée, jusqu'à la dernière, s'atteint en entier sans passer sous le pied fixe.
  const zone = nav(page);
  const sizes = await zone.evaluate((e) => ({ scroll: e.scrollHeight, client: e.clientHeight, overflow: getComputedStyle(e).overflowY }));
  expect(sizes.overflow).toBe("auto");
  expect(sizes.scroll).toBeGreaterThan(sizes.client);
  for (const label of ["Mes clients", "Pour mon comptable"]) {
    const entry = zone.getByRole("button", { name: label });
    await entry.scrollIntoViewIfNeeded();
    const visible = await entry.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const box = el.closest("nav")!.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 2);
      return r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5 && !!hit && el.contains(hit);
    });
    expect(visible, label).toBe(true);
  }
  await shot(page, "07-barre-defilee-fenetre-basse");
  await zone.getByRole("button", { name: "Pour mon comptable" }).click();
  await expect(page.getByRole("heading", { name: "Pour mon comptable" })).toBeVisible();
});

test("nom d'entreprise très long : une ligne coupée, barre toujours à 252 px", async ({ page, request }) => {
  test.setTimeout(60_000);
  await ready(page, request, "Hugo");
  const legalName = "Établissements Hoarau Frères et Associés Menuiserie Charpente Couverture";
  const identity = { siret: randomSiret(), legalName, addressLine1: "12 rue des Lilas", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" };
  expect((await request.put(`${API}/company/identity`, { headers: await headersOf(page), data: identity })).ok()).toBe(true);
  await page.reload();
  const name = sidebar(page).getByText(/^Établissements Hoarau/);
  await expect(name).toHaveAttribute("title", legalName);
  expect(await name.evaluate((e) => e.getBoundingClientRect().height)).toBeLessThan(30);
  expect(await page.locator("aside").evaluate((e) => e.getBoundingClientRect().width)).toBe(252);
});

test("serveur injoignable : seules les entrées utilisables hors ligne restent actives, aucune requête au clic", async ({ page, request }) => {
  test.setTimeout(90_000);
  await ready(page, request, "Yann");
  await page.route(`${API}/**`, (r) => r.abort());
  await page.reload();
  await expect(page.getByText(/Hors connexion/)).toBeVisible();
  await expect(nav(page).getByRole("button", { name: "Mes factures" })).toBeDisabled();
  await expect(nav(page).getByRole("button", { name: "Mes devis" })).toBeEnabled();
  await expect(sidebar(page).getByText("Il faut du réseau pour les autres écrans.")).toBeVisible();
  await shot(page, "04-hors-ligne");
  const calls: string[] = [];
  page.on("request", (r) => calls.push(r.url()));
  await nav(page).getByRole("button", { name: "Mes factures" }).click({ force: true });
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Martin");
  await expect(page.getByText("La recherche demande du réseau.")).toBeVisible();
  await page.waitForTimeout(500);
  expect(calls.filter((u) => u.startsWith(API))).toEqual([]);
  await page.keyboard.press("Escape");

  // Le serveur revient sans évènement « réseau retrouvé » : la barre se réactive d'elle-même, sans clic sur Accueil.
  await nav(page).getByRole("button", { name: "Mes devis" }).click();
  await expect(page.getByRole("heading", { name: "Mes devis" })).toBeVisible();
  await page.unroute(`${API}/**`);
  await expect(nav(page).getByRole("button", { name: "Mes factures" })).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Mes devis" })).toBeVisible();
});

test("réseau coupé sur l'appareil puis revenu ; recherche en échec dite en clair", async ({ page, request, context }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await ready(page, request, "Lina");
  // Recherche coupée en route : message clair, aucune erreur.
  await page.route(`${API}/search?**`, (r) => r.abort());
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Martin");
  await expect(page.getByText("Recherche impossible pour l'instant.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.unroute(`${API}/search?**`);
  // Appareil hors réseau : seules les entrées hors ligne restent actives ; au retour, tout revient.
  await context.setOffline(true);
  await expect(nav(page).getByRole("button", { name: "Mes factures" })).toBeDisabled();
  await expect(nav(page).getByRole("button", { name: "Mes devis" })).toBeEnabled();
  await context.setOffline(false);
  await expect(nav(page).getByRole("button", { name: "Mes factures" })).toBeEnabled({ timeout: 20_000 });
  expect(errors.filter((e) => !/Failed to fetch|ERR_INTERNET_DISCONNECTED|ERR_FAILED|net::/.test(e))).toEqual([]);
});

test("mouvement réduit demandé : aucune transition dans la barre ni la palette", async ({ page, request }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await ready(page, request, "Noam");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  const moving = await page.evaluate(() =>
    [...document.querySelectorAll("aside *, [role='dialog'] *")]
      .map((e) => getComputedStyle(e))
      .filter((c) => (c.transitionDuration.split(",").some((d) => parseFloat(d) > 0) && c.transitionProperty !== "none") || c.animationName !== "none").length,
  );
  expect(moving).toBe(0);
});

test("Réglages : un réglage ouvert depuis Réglages y revient", async ({ page, request }) => {
  test.setTimeout(60_000);
  const errors = watchErrors(page);
  await ready(page, request, "Sami");
  await page.getByRole("button", { name: "Réglages" }).click();
  await expect(page.getByRole("heading", { name: "Réglages" })).toBeVisible();
  await shot(page, "05-reglages");
  await page.getByRole("main").getByRole("button", { name: "Réglages des devis" }).click();
  await expect(page.getByRole("heading", { name: "Réglages des devis" })).toBeVisible();
  await page.getByRole("button", { name: /Retour/ }).first().click();
  await expect(page.getByRole("heading", { name: "Réglages" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("salarié sur ordinateur : ses écrans Terrain, sans barre latérale", async ({ page, request }) => {
  test.setTimeout(60_000);
  const code = await createFieldUserViaApi(request, "Karim");
  await ownAddress(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await page.getByLabel("Code d'accès").fill(code);
  await page.getByRole("button", { name: "Me connecter" }).click();
  await expect(page.getByText("TIMBAK", { exact: true })).toBeVisible();
  await expect(page.locator("aside")).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("clic dans la barre pendant que l'accueil se charge : l'écran choisi reste affiché", async ({ page, request }) => {
  test.setTimeout(60_000);
  await ready(page, request, "Ines");
  await nav(page).getByRole("button", { name: "Mes clients" }).click();
  await expect(page.getByRole("heading", { name: "Mes clients" })).toBeVisible();
  // Accueil lent (briefing qui tarde) : la personne clique ailleurs avant qu'il n'arrive.
  await page.route(`${API}/home`, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await nav(page).getByRole("button", { name: "Accueil" }).click();
  await nav(page).getByRole("button", { name: "Mes devis" }).click();
  await expect(page.getByRole("heading", { name: "Mes devis" })).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(page.getByRole("heading", { name: "Mes devis" })).toBeVisible();
  await expect(nav(page).getByRole("button", { name: "Mes devis" })).toHaveAttribute("aria-current", "page");
});

test("écran de connexion : logo officiel centré, lisible et contrasté", async ({ page }) => {
  const errors = watchErrors(page);
  await ownAddress(page);
  await page.goto("/");
  const logo = page.locator("main [data-brand='logo']");
  await expect(logo).toBeVisible();
  const h = await logo.evaluate((e) => e.getBoundingClientRect().height);
  expect(h).toBeGreaterThanOrEqual(32);
  expect(h).toBeLessThanOrEqual(36);
  expect(await checkContrast(page)).toEqual([]);
  await shot(page, "00-connexion");
  expect(errors).toEqual([]);
});

test("un écran qui se met à jour pendant le chargement de l'accueil n'empêche pas l'accueil d'arriver", async ({ page, request }) => {
  test.setTimeout(60_000);
  await signupViaApi(page, request, "Rose");
  await finishOnboardingViaApi(page, request);
  const q = await signedQuoteViaApi(page, request, { clientEmail: null });
  await page.reload();
  await nav(page).getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: new RegExp(q.number) }).click();
  // Accord programmé (5 s) : il s'enregistre et met la fiche à jour sur place pendant que l'accueil, lent, se charge.
  await page.getByRole("button", { name: "Le client a accepté" }).click();
  await page.route(`${API}/home`, async (route) => {
    await new Promise((r) => setTimeout(r, 7000));
    await route.continue();
  });
  await nav(page).getByRole("button", { name: "Accueil" }).click();
  await expect(page.getByText("Accord du client enregistré.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("heading", { name: "Bonjour Rose" })).toBeVisible({ timeout: 15_000 });
});

test("pièce qui se charge puis clic dans la barre : l'écran choisi l'emporte", async ({ page, request }) => {
  test.setTimeout(60_000);
  await signupViaApi(page, request, "Hana");
  await finishOnboardingViaApi(page, request);
  const q = await signedQuoteViaApi(page, request, { clientEmail: null });
  await page.reload();
  await expect(nav(page)).toBeVisible();
  // Devis demandé depuis la palette (serveur lent), puis clic ailleurs avant qu'il n'arrive.
  await page.route(`${API}/quotes/${q.id}`, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill(q.number);
  await page.getByRole("option", { name: new RegExp(q.number) }).click();
  await nav(page).getByRole("button", { name: "Mes factures" }).click();
  await expect(page.getByRole("heading", { name: "Mes factures" })).toBeVisible();
  await page.waitForTimeout(3000);
  await expect(page.getByRole("heading", { name: "Mes factures" })).toBeVisible();
});

test("en sortant d'un réglage, la barre montre le nouveau nom de l'entreprise", async ({ page, request }) => {
  test.setTimeout(60_000);
  await ready(page, request, "Tom");
  await page.getByRole("button", { name: "Réglages" }).click();
  const identity = { siret: randomSiret(), legalName: "Menuiserie des Hauts", addressLine1: "12 rue des Lilas", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" };
  expect((await request.put(`${API}/company/identity`, { headers: await headersOf(page), data: identity })).ok()).toBe(true);
  await page.getByRole("main").getByRole("button", { name: "Réglages des devis" }).click();
  await page.getByRole("button", { name: /Retour/ }).first().click();
  await expect(page.getByRole("heading", { name: "Réglages" })).toBeVisible();
  await expect(sidebar(page).getByText("Menuiserie des Hauts", { exact: true })).toBeVisible();
});
