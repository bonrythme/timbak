import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, signedQuoteViaApi, signupViaApi, watchErrors } from "./support.js";

/* T3.1 — dirigeant : devis accepté → « Créer le chantier » (libellés seuls), salarié assigné, fil des envois. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T3.1";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Buffer.alloc(200, 5)]);
const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(200, 1)]);

test("devis accepté → chantier prérempli sans prix → salarié assigné → la fiche montre sa photo et son vocal", async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  const q = await signedQuoteViaApi(page, request, { clientEmail: null });
  expect((await request.post(`${API}/quotes/${q.id}/accept`, { headers })).ok()).toBe(true);
  const field = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Karim" } })).json()) as { code: string };
  const fieldToken = ((await (await request.post(`${API}/auth/pair`, { data: { code: field.code } })).json()) as { token: string }).token;
  await page.reload();

  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: new RegExp(q.number) }).click();
  await page.getByRole("button", { name: "Créer le chantier" }).click();
  await expect(page.getByRole("heading", { name: "Nouveau chantier" })).toBeVisible();
  await expect(page.getByLabel("Titre")).toHaveValue("Mme Payet");
  await expect(page.getByLabel("Étape 1", { exact: true })).toHaveValue("Pose de radiateur");
  await expect(page.getByLabel("Lieu")).toHaveValue("12 chemin des Hauts, 69002 Lyon");
  expect(await page.locator("main").innerText()).not.toMatch(/€|189/);
  await page.getByRole("checkbox", { name: "Karim" }).click();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-01-nouveau");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("À faire", { exact: true })).toBeVisible();
  await expect(page.getByText("Karim", { exact: true })).toBeVisible();

  // Le salarié envoie une photo et un vocal (par l'API, comme son téléphone).
  const missionId = ((await (await request.get(`${API}/field/missions`, { headers: { authorization: `Bearer ${fieldToken}` } })).json()) as { id: string }[])[0]!.id;
  const send = (body: Buffer, type: string, extra: Record<string, string> = {}) =>
    request.post(`${API}/missions/${missionId}/reports`, { headers: { authorization: `Bearer ${fieldToken}`, "content-type": type, "x-report-id": crypto.randomUUID(), "x-captured-at": new Date().toISOString(), ...extra }, data: body });
  // Vraie photo (dessinée dans la page) pour que la vignette s'affiche.
  const photo = Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 400;
      c.height = 300;
      const g = c.getContext("2d")!;
      g.fillStyle = "#4a7";
      g.fillRect(0, 0, 400, 300);
      g.fillStyle = "#eee";
      g.fillRect(60, 60, 280, 180);
      return c.toDataURL("image/jpeg", 0.8).split(",")[1]!;
    }),
    "base64",
  );
  expect((await send(photo, "image/jpeg")).status()).toBe(201);
  expect((await send(webm, "audio/webm;codecs=opus", { "x-duration-ms": "35000" })).status()).toBe(201);

  await page.getByRole("button", { name: "Marquer commencé" }).click();
  await expect(page.getByText("Commencé", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Mes chantiers" }).click();
  await expect(page.getByRole("heading", { name: "Mes chantiers" })).toBeVisible();
  await expect(page.getByText(/2 envois/)).toBeVisible();
  await page.getByRole("button", { name: /Mme Payet/ }).click();
  const feed = page.getByRole("region", { name: "Remontées" });
  await expect(feed.getByRole("img", { name: "Photo de Karim" })).toBeVisible();
  await expect(feed.getByLabel("Vocal de Karim")).toBeVisible();
  await expect(feed.getByText("0:00 / 0:35")).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  await shot(page, "desktop-02-fiche");

  await page.getByRole("button", { name: "Marquer terminé" }).click();
  await expect(page.getByRole("button", { name: "Rouvrir" })).toBeVisible();
  expect((await send(jpeg, "image/jpeg")).status()).toBe(404);
  await page.getByRole("button", { name: "Rouvrir" }).click();
  await expect(page.getByText("Commencé", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("T3.3 : la photo du salarié se range dans le dossier administratif de la mission", async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  const q = await signedQuoteViaApi(page, request, { clientEmail: null });
  expect((await request.post(`${API}/quotes/${q.id}/accept`, { headers })).ok()).toBe(true);
  const field = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Karim" } })).json()) as { userId: string; code: string };
  const fieldToken = ((await (await request.post(`${API}/auth/pair`, { data: { code: field.code } })).json()) as { token: string }).token;
  const draft = (await (await request.get(`${API}/quotes/${q.id}/mission-draft`, { headers })).json()) as Record<string, unknown> & { clientId: string };
  const mission = await request.post(`${API}/missions`, { headers, data: { ...draft, assignees: [field.userId] } });
  expect(mission.status()).toBe(201);
  const missionId = ((await mission.json()) as { id: string }).id;
  const item = (label: string, accept: string) => ({ label, instructions: "", accept, checks: ["LISIBLE"] });
  const list = (await (await request.post(`${API}/piece-lists`, { headers, data: { name: "Pose", items: [item("Photo du compteur", "PHOTO"), item("Attestation", "PDF")], catalogItemIds: [] } })).json()) as { id: string };
  const folder = (await (await request.post(`${API}/folders`, { headers, data: { clientId: draft.clientId, listIds: [list.id], missionId } })).json()) as { id: string };
  const photo = Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 400;
      c.height = 300;
      const g = c.getContext("2d")!;
      g.fillStyle = "#4a7";
      g.fillRect(0, 0, 400, 300);
      return c.toDataURL("image/jpeg", 0.8).split(",")[1]!;
    }),
    "base64",
  );
  const sent = await request.post(`${API}/missions/${missionId}/reports`, { headers: { authorization: `Bearer ${fieldToken}`, "content-type": "image/jpeg", "x-report-id": crypto.randomUUID(), "x-captured-at": new Date().toISOString() }, data: photo });
  expect(sent.status()).toBe(201);

  await page.reload();
  await page.getByRole("button", { name: "Mes chantiers" }).click();
  await page.getByRole("button", { name: /Mme Payet/ }).click();
  const feed = page.getByRole("region", { name: "Remontées" });
  await expect(feed.getByRole("img", { name: "Photo de Karim" })).toBeVisible();
  await feed.getByRole("button", { name: "Ranger dans le dossier" }).click();
  const picker = feed.getByRole("group", { name: "Choisir la pièce" });
  // Seules les pièces qui prennent une photo sont proposées.
  await expect(picker.getByRole("button", { name: "Attestation" })).toHaveCount(0);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-07-ranger-photo");
  await picker.getByRole("button", { name: "Photo du compteur" }).click();
  await expect(feed.getByText("Photo rangée dans « Photo du compteur ».")).toBeVisible();

  const f = (await (await request.get(`${API}/folders/${folder.id}`, { headers })).json()) as { pieces: { label: string; status: string; files: { source: string }[] }[] };
  const piece = f.pieces.find((p) => p.label === "Photo du compteur")!;
  expect([piece.status, piece.files.map((x) => x.source)]).toEqual(["RECUE", ["TERRAIN"]]);
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(errors).toEqual([]);
});
