import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type BrowserContextOptions, type Page } from "@playwright/test";
import { API, ownAddress, checkContrast, checkReadable, FORBIDDEN_WORDS, lastCodeFor, uniqueEmail, watchErrors } from "./support.js";

/* T3.1 — Mode Terrain : code d'accès, mission ouverte directement, Photo et Vocal, contraste ≥ 7:1, déconnexion. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T3.1";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

async function adminWithMission(request: APIRequestContext) {
  const email = uniqueEmail("terrain");
  const ip = { "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` };
  await request.post(`${API}/auth/signup`, { headers: ip, data: { organizationName: "Plomberie du Lagon", displayName: "Paul", email } });
  const token = ((await (await request.post(`${API}/auth/login/verify`, { headers: ip, data: { email, code: await lastCodeFor(email) } })).json()) as { token: string }).token;
  const headers = { authorization: `Bearer ${token}` };
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  const karim = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Karim" } })).json()) as { userId: string; code: string };
  const lea = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Léa" } })).json()) as { userId: string; code: string };
  const m = await request.post(`${API}/missions`, {
    headers,
    data: {
      title: "Salle de bain Martin",
      place: "12 rue des Lilas, 97400 Saint-Denis",
      contactName: "Mme Martin",
      contactPhone: "06 12 34 56 78",
      steps: ["Dépose baignoire", "Pose receveur"],
      instructions: "Clé chez la voisine",
      assignees: [karim.userId],
    },
  });
  expect(m.status()).toBe(201);
  return { headers, karim, lea, missionId: ((await m.json()) as { id: string }).id };
}

async function pair(page: Page, code: string) {
  await ownAddress(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await page.getByLabel("Code d'accès").fill(code);
  await page.getByRole("button", { name: "Me connecter" }).click();
}

/** Photo JPEG de 2 000 × 1 500 dessinée dans la page (le téléphone la réduira). */
async function bigJpeg(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 2000;
    c.height = 1500;
    const g = c.getContext("2d")!;
    for (let i = 0; i < 300; i++) {
      g.fillStyle = `hsl(${(i * 37) % 360} 60% 50%)`;
      g.fillRect((i * 97) % 2000, (i * 53) % 1500, 120, 90);
    }
    return c.toDataURL("image/jpeg", 0.95).split(",")[1]!;
  });
  return Buffer.from(b64, "base64");
}

/** Couleurs du texte visible de l'écran et contraste minimal sur le fond de l'écran. */
async function textContrast(page: Page): Promise<{ colors: string[]; min: number }> {
  return page.evaluate(() => {
    const lum = (rgb: string) => {
      const [r, g, b] = rgb.match(/\d+/g)!.slice(0, 3).map(Number).map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const bgOf = (el: Element | null): string => {
      for (let e = el; e; e = e.parentElement) {
        const c = getComputedStyle(e).backgroundColor;
        if (c && !c.includes("rgba(0, 0, 0, 0)") && c !== "transparent") return c;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    const els = [...document.querySelectorAll("main *")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && [...e.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "");
    });
    const colors = [...new Set(els.map((e) => getComputedStyle(e).color))];
    const ratios = els.map((e) => {
      const a = lum(getComputedStyle(e).color);
      const b = lum(bgOf(e));
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
    return { colors, min: Math.min(...ratios) };
  });
}

test("Mode Terrain : la mission s'ouvre directement, photo et vocal partent après 5 s, rien de financier", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  const { karim, lea } = await adminWithMission(request);

  await pair(page, karim.code);
  // Une seule mission : elle s'ouvre directement.
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  await expect(page.getByText("Chantier", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "06 12 34 56 78" })).toHaveAttribute("href", "tel:0612345678");
  // Rechargement : la session tient, la mission se rouvre.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  await shot(page, "terrain-01-mission");

  // Photo : réduite sur le téléphone, bandeau 5 s, puis envoyée.
  await page.getByLabel("Prendre une photo").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: await bigJpeg(page) });
  await expect(page.getByText("Photo prête")).toBeVisible();
  await shot(page, "terrain-02-bandeau");
  await expect(page.getByRole("region", { name: "Envoyé aujourd'hui" }).getByText(/✓ Photo \d\d:\d\d/)).toBeVisible({ timeout: 10_000 });

  // [Annuler] : rien ne part.
  await page.getByLabel("Prendre une photo").setInputFiles({ name: "photo2.jpg", mimeType: "image/jpeg", buffer: await bigJpeg(page) });
  await page.getByRole("button", { name: /Annuler/ }).click();
  await page.waitForTimeout(6000);
  await expect(page.getByRole("region", { name: "Envoyé aujourd'hui" }).getByText(/✓ Photo/)).toHaveCount(1);

  // Vocal : micro simulé, 2 s.
  await page.getByRole("button", { name: "Vocal" }).click();
  await expect(page.getByRole("button", { name: /Arrêter/ })).toBeVisible();
  await page.waitForTimeout(2200);
  await page.getByRole("button", { name: /Arrêter/ }).click();
  await expect(page.getByText(/Vocal prêt/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Envoyé aujourd'hui" }).getByText(/✓ Vocal 0:0\d/)).toBeVisible({ timeout: 10_000 });
  await shot(page, "terrain-03-envoye");

  // T3.2 étape 2 : le vocal est mis par écrit et rangé pour le dirigeant seulement ; le salarié n'en voit rien.
  const fieldHeaders = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const fieldMissionId = ((await (await request.get(`${API}/field/missions`, { headers: fieldHeaders })).json()) as { id: string }[])[0]!.id;
  expect((await request.get(`${API}/missions/${fieldMissionId}/reports`, { headers: fieldHeaders })).status()).toBe(403);
  await page.waitForTimeout(3000);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(/Ce qu'a dit|Ce qui a été dit|Mise par écrit|Rien de particulier|d'après le vocal|Écarter/);

  const text = await page.locator("main").innerText();
  expect(text).not.toContain("€");
  expect(text).not.toMatch(FORBIDDEN_WORDS);
  const c = await textContrast(page);
  expect(c.colors.every((x) => x === "rgb(255, 255, 255)" || x === "rgb(227, 227, 227)")).toBe(true);
  expect(c.min).toBeGreaterThanOrEqual(7);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });

  // Déconnexion : retour à l'écran de connexion.
  await page.getByRole("button", { name: "Retour à la liste" }).click();
  await expect(page.getByRole("heading", { name: "Mes chantiers" })).toBeVisible();
  await shot(page, "terrain-04-liste");
  await page.getByRole("button", { name: "Me déconnecter" }).click();
  await expect(page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" })).toBeVisible();
  expect(errors.filter((e) => !e.includes("401"))).toEqual([]);

  // Une collègue non assignée ne voit rien.
  const other = await (await browser.newContext(test.info().project.use as BrowserContextOptions)).newPage();
  await pair(other, lea.code);
  await expect(other.getByText("Aucun chantier pour vous en ce moment.")).toBeVisible();
  await shot(other, "terrain-05-collegue");
  await other.close();
});

test("quitter la mission pendant les 5 s : la photo part quand même (rien ne se perd en silence)", async ({ page, request }) => {
  test.setTimeout(60_000);
  const errors = watchErrors(page);
  const { headers, karim, missionId } = await adminWithMission(request);
  await pair(page, karim.code);
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  await page.getByLabel("Prendre une photo").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: await bigJpeg(page) });
  await expect(page.getByText("Photo prête")).toBeVisible();
  await page.getByRole("button", { name: "Retour à la liste" }).click();
  await expect(page.getByRole("heading", { name: "Mes chantiers" })).toBeVisible();
  await expect
    .poll(async () => ((await (await request.get(`${API}/missions/${missionId}/reports`, { headers })).json()) as unknown[]).length, { timeout: 10_000 })
    .toBe(1);
  expect(errors).toEqual([]);
});

test("T4.4 : le Mode Terrain garde ses couleurs, ses 2 boutons et son contraste ; seul le monogramme s'ajoute", async ({ page, request }) => {
  test.setTimeout(60_000);
  const errors = watchErrors(page);
  const { karim } = await adminWithMission(request);
  await pair(page, karim.code);
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();

  const style = (loc: ReturnType<Page["locator"]>) =>
    loc.evaluate((e) => {
      const s = getComputedStyle(e);
      return { bg: s.backgroundColor, color: s.color, border: s.borderTopColor, radius: s.borderTopLeftRadius, font: s.fontFamily };
    });
  const main = await style(page.locator("main"));
  expect(main.bg).toBe("rgb(19, 19, 20)");
  expect(main.font).toMatch(/^"?Inter/);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(19, 19, 20)");
  const photo = await style(page.getByRole("button", { name: "Photo", exact: true }));
  expect(photo).toMatchObject({ bg: "rgb(30, 31, 32)", color: "rgb(255, 255, 255)", border: "rgb(129, 201, 149)", radius: "20px" });
  const vocal = await style(page.getByRole("button", { name: "Vocal", exact: true }));
  expect(vocal).toMatchObject({ bg: "rgb(30, 31, 32)", color: "rgb(255, 255, 255)", border: "rgb(168, 199, 250)", radius: "20px" });
  expect((await style(page.getByText("TIMBAK", { exact: true }))).color).toBe("rgb(227, 227, 227)");
  // Toujours 2 boutons en bas, aucune barre latérale ; le monogramme est devant « TIMBAK ».
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.locator("main [data-brand='mark']")).toHaveCount(1);
  expect(await page.locator("main div.sticky button").count()).toBe(2);

  // Point ambre de l'attente (hors ligne) : même teinte qu'avant.
  await page.context().setOffline(true);
  await page.getByLabel("Prendre une photo").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: await bigJpeg(page) });
  const dot = page.locator("main [role='status'] span.rounded-full").first();
  await expect(dot).toBeVisible({ timeout: 15_000 });
  expect(await dot.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgb(253, 214, 99)");
  await page.context().setOffline(false);

  expect(await checkContrast(page, 7, "main")).toEqual([]);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch|net::/.test(e))).toEqual([]);
});

test.describe("T4.3 1c : téléphone réglé sur Paris, entreprise à La Réunion", () => {
  test.use({ timezoneId: "Europe/Paris" });
  test("le Mode Terrain montre l'heure de l'entreprise (comme son dirigeant), pas celle du téléphone", async ({ page, request }) => {
    test.setTimeout(60_000);
    const errors = watchErrors(page);
    const { headers, karim } = await adminWithMission(request);
    const answers = { territory: "REUNION", isMicro: true, microActivity: "VENTE", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2025-03-01", chargesVat: "YES", declarationPeriod: "TRIMESTRIELLE", secondMicroActivity: null };
    const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
    expect((await request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } })).ok()).toBe(true);

    await pair(page, karim.code);
    await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
    await page.getByLabel("Prendre une photo").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: await bigJpeg(page) });
    const line = page.getByRole("region", { name: "Envoyé aujourd'hui" }).getByText(/✓ Photo \d\d:\d\d/);
    await expect(line).toBeVisible({ timeout: 10_000 });
    const shown = (await line.innerText()).match(/\d\d:\d\d/)![0];
    // Heure de La Réunion (à une minute près), jamais celle de Paris (3 heures d'écart).
    const reunion = [0, 60_000].map((ago) => new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Indian/Reunion" }).format(new Date(Date.now() - ago)));
    expect(reunion).toContain(shown);
    await shot(page, "terrain-fuseau-reunion");
    expect(errors).toEqual([]);
  });
});
