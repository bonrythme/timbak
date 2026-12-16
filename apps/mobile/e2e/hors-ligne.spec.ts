import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { API, ownAddress, lastCodeFor, uniqueEmail, watchErrors } from "./support.js";

/* T3.2 étape 1 — Mode Terrain sans réseau : prises gardées sur le téléphone, envoyées seules au retour du réseau. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T3.2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

async function adminWithMission(request: APIRequestContext) {
  const email = uniqueEmail("horsligne");
  const ip = { "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` };
  await request.post(`${API}/auth/signup`, { headers: ip, data: { organizationName: "Plomberie du Lagon", displayName: "Paul", email } });
  const token = ((await (await request.post(`${API}/auth/login/verify`, { headers: ip, data: { email, code: await lastCodeFor(email) } })).json()) as { token: string }).token;
  const headers = { authorization: `Bearer ${token}` };
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  const karim = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Karim" } })).json()) as { userId: string; code: string };
  const lea = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Léa" } })).json()) as { userId: string; code: string };
  const m = await request.post(`${API}/missions`, {
    headers,
    data: { title: "Salle de bain Martin", place: "12 rue des Lilas, 97400 Saint-Denis", contactName: null, contactPhone: null, steps: ["Dépose baignoire"], instructions: null, assignees: [karim.userId] },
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

async function jpeg(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 400;
    c.height = 300;
    const g = c.getContext("2d")!;
    g.fillStyle = "#3a7";
    g.fillRect(0, 0, 400, 300);
    return c.toDataURL("image/jpeg", 0.9).split(",")[1]!;
  });
  return Buffer.from(b64, "base64");
}

/** Une photo, puis les 5 s du bandeau [Annuler] laissées passer. */
async function photo(page: Page, waiting: number) {
  await page.getByLabel("Prendre une photo").setInputFiles({ name: "p.jpg", mimeType: "image/jpeg", buffer: await jpeg(page) });
  await expect(page.getByText(`En attente de réseau (${waiting})`)).toBeVisible({ timeout: 10_000 });
}

async function vocal(page: Page, waiting: number) {
  await page.getByRole("button", { name: "Vocal" }).click();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: /Arrêter/ }).click();
  await expect(page.getByText(`En attente de réseau (${waiting})`)).toBeVisible({ timeout: 10_000 });
}

const reportsOf = async (request: APIRequestContext, headers: Record<string, string>, id: string) =>
  ((await (await request.get(`${API}/missions/${id}/reports`, { headers })).json()) as unknown[]).length;

const databases = (page: Page) => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name ?? ""));

const offline = (ctx: BrowserContext, on: boolean) => ctx.setOffline(on);

test("sans réseau : mission rouverte depuis le téléphone, 2 photos + 1 vocal en attente, envoyés seuls au retour du réseau", async ({ page, context, request }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  const { headers, karim, missionId } = await adminWithMission(request);
  await pair(page, karim.code);
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();

  await offline(context, true);
  await page.getByRole("button", { name: "Retour à la liste" }).click();
  await expect(page.getByText(/Hors connexion — dernières infos du \d\d:\d\d/)).toBeVisible();
  await page.getByRole("button", { name: /Salle de bain Martin/ }).click();
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  await expect(page.getByText(/Hors connexion — dernières infos du/)).toBeVisible();

  await photo(page, 1);
  await photo(page, 2);
  await vocal(page, 3);
  await shot(page, "terrain-01-en-attente");
  expect(await reportsOf(request, headers, missionId)).toBe(0);

  await offline(context, false);
  const sent = page.getByRole("region", { name: "Envoyé aujourd'hui" });
  await expect(sent.getByText(/✓ (Photo|Vocal)/)).toHaveCount(3, { timeout: 20_000 });
  await expect(sent.getByText(/✓ Vocal 0:0\d · \d\d:\d\d/)).toBeVisible();
  await expect(page.getByText(/En attente de réseau/)).toHaveCount(0);
  // Retour du réseau : le bandeau « Hors connexion » disparaît de lui-même (retour de Nicolas, capture du 15/12).
  await expect(page.getByText(/Hors connexion/)).toHaveCount(0);
  await expect.poll(() => reportsOf(request, headers, missionId)).toBe(3);
  await shot(page, "terrain-02-envoye");
  // Les échecs de réseau voulus (hors ligne) ne sont pas des erreurs de l'application.
  expect(errors.filter((e) => !/Failed to fetch|ERR_INTERNET_DISCONNECTED|net::/.test(e))).toEqual([]);
});

test("mission fermée pendant la coupure : « Pas envoyé », plus aucune tentative ensuite", async ({ page, context, request }) => {
  test.setTimeout(90_000);
  const { headers, karim, missionId } = await adminWithMission(request);
  await pair(page, karim.code);
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  await offline(context, true);
  await photo(page, 1);
  expect((await request.post(`${API}/missions/${missionId}/status`, { headers, data: { to: "ANNULEE" } })).status()).toBe(200);

  let posts = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/reports")) posts++;
  });
  await offline(context, false);
  await expect(page.getByText("Pas envoyé — ce chantier n'est plus ouvert")).toBeVisible({ timeout: 20_000 });
  await shot(page, "terrain-03-pas-envoye");
  const after = posts;
  await offline(context, true);
  await offline(context, false);
  await page.waitForTimeout(3000);
  expect(posts).toBe(after);
  await page.getByRole("button", { name: "Supprimer" }).click();
  await expect(page.getByText("Pas envoyé")).toHaveCount(0);
});

test("déconnexion avec un envoi en attente : avertissement, puis plus rien sur le téléphone", async ({ page, context, request }) => {
  test.setTimeout(90_000);
  const { karim } = await adminWithMission(request);
  await pair(page, karim.code);
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  expect(await databases(page)).toContain(`timbak-${karim.userId}`);
  await offline(context, true);
  await photo(page, 1);
  await page.getByRole("button", { name: "Retour à la liste" }).click();
  await page.getByRole("button", { name: "Me déconnecter" }).click();
  await expect(page.getByRole("heading", { name: "Me déconnecter ?" })).toBeVisible();
  await expect(page.getByText(/Si vous vous déconnectez, ils seront perdus/)).toBeVisible();
  await shot(page, "terrain-04-deconnexion");
  await page.getByRole("button", { name: "Me déconnecter quand même" }).click();
  // Hors ligne, la déconnexion efface quand même tout.
  await expect(page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" })).toBeVisible();
  await expect.poll(() => databases(page)).not.toContain(`timbak-${karim.userId}`);
  await offline(context, false);
});

test("accès retiré pendant la coupure, puis une collègue sur le même téléphone : elle ne voit rien du premier", async ({ page, context, request }) => {
  test.setTimeout(90_000);
  const { headers, karim, lea } = await adminWithMission(request);
  await pair(page, karim.code);
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  await offline(context, true);
  await photo(page, 1);
  expect((await request.post(`${API}/team/${karim.userId}/disable`, { headers })).status()).toBeLessThan(300);
  await offline(context, false);
  // Au retour du réseau : 401, retour à la connexion, aucun chantier visible.
  await expect(page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Salle de bain Martin")).toHaveCount(0);

  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await page.getByLabel("Code d'accès").fill(lea.code);
  await page.getByRole("button", { name: "Me connecter" }).click();
  await expect(page.getByText("Aucun chantier pour vous en ce moment.")).toBeVisible();
  await expect(page.getByText(/En attente de réseau|Salle de bain Martin/)).toHaveCount(0);
  await shot(page, "terrain-05-collegue");
});

test("hors-ligne refusé par le téléphone (navigation privée) : l'application marche en ligne et le dit", async ({ page, request }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { value: { open: () => { throw new DOMException("refusé", "SecurityError"); }, databases: async () => [] } });
  });
  const { headers, karim, missionId } = await adminWithMission(request);
  await pair(page, karim.code);
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  await expect(page.getByText(/Hors-ligne indisponible sur cet appareil/)).toBeVisible();
  await page.getByLabel("Prendre une photo").setInputFiles({ name: "p.jpg", mimeType: "image/jpeg", buffer: await jpeg(page) });
  await expect(page.getByRole("region", { name: "Envoyé aujourd'hui" }).getByText(/✓ Photo/)).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => reportsOf(request, headers, missionId)).toBe(1);
});

test("T4.3 1c : une prise attend le réseau depuis plus d'un jour → ligne ambre dans la mission, qui disparaît une fois partie", async ({ page, context, request }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await page.clock.install({ time: new Date() });
  const { karim } = await adminWithMission(request);
  await pair(page, karim.code);
  await expect(page.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  const stale = page.getByText("Des envois attendent depuis plus d'un jour : retrouvez du réseau pour qu'ils partent.");

  await offline(context, true);
  await photo(page, 1);
  await expect(page.getByText(/En attente de réseau \(1\)/)).toBeVisible();
  await expect(stale).toHaveCount(0);
  // Un jour et une heure plus tard, toujours sans réseau : la mission rouverte le dit.
  await page.clock.fastForward("25:00:00");
  await page.getByRole("button", { name: "Retour à la liste" }).click();
  await page.getByRole("button", { name: /Salle de bain Martin/ }).click();
  await expect(stale).toBeVisible();
  await shot(page, "terrain-03-attente-plus-d-un-jour");

  await offline(context, false);
  await expect(page.getByText(/En attente de réseau/)).toHaveCount(0, { timeout: 20_000 });
  await expect(stale).toHaveCount(0);
  expect(errors.filter((e) => !/Failed to fetch|ERR_INTERNET_DISCONNECTED|net::/.test(e))).toEqual([]);
});
