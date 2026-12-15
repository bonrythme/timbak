import { expect, test } from "@playwright/test";
import { API, finishOnboardingViaApi, folderWithLink, ownAddress, seedFolderFile, signupViaApi, watchErrors } from "./support.js";

/* T3.3 étape 2 (PR 2a) — salarié : aucune entrée « Dossiers administratifs », et le serveur refuse (403). */
test("salarié : aucun dossier administratif, ni à l'écran ni par le serveur", async ({ page, request }) => {
  const errors = watchErrors(page);
  const { headers, folderId } = await folderWithLink(request);
  const karim = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Karim" } })).json()) as { code: string };

  const ip = { "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` };
  const field = ((await (await request.post(`${API}/auth/pair`, { headers: ip, data: { code: karim.code } })).json()) as { token: string }).token;
  const fh = { authorization: `Bearer ${field}` };
  for (const path of ["/folders", `/folders/${folderId}`, "/piece-lists", `/folders/${folderId}/link`, `/folders/${folderId}/email-draft`]) {
    expect((await request.get(`${API}${path}`, { headers: fh })).status(), path).toBe(403);
  }
  expect((await request.post(`${API}/folders/${folderId}/archive`, { headers: fh, data: {} })).status()).toBe(403);

  await ownAddress(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  const again = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Léa" } })).json()) as { code: string };
  await page.getByLabel("Code d'accès").fill(again.code);
  await page.getByRole("button", { name: "Me connecter" }).click();
  await expect(page.locator("main")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(/Dossiers administratifs|pièces/i)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("dirigeant sur téléphone : pas de « Télécharger le dossier » ni de « Télécharger » (relecture Fable)", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const list = (await (await request.post(`${API}/piece-lists`, { headers, data: { name: "Pose", items: [{ label: "Avis d'imposition", instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] }], catalogItemIds: [] } })).json()) as { id: string };
  const client = (await (await request.post(`${API}/clients`, { headers, data: { name: "M. Hoarau", email: null, phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null } })).json()) as { id: string };
  const folder = (await (await request.post(`${API}/folders`, { headers, data: { clientId: client.id, listIds: [list.id] } })).json()) as { id: string; pieces: { id: string }[] };
  seedFolderFile(folder.pieces[0]!.id);
  await page.reload();
  await page.getByRole("button", { name: "Dossiers administratifs" }).click();
  await page.getByRole("button", { name: /M\. Hoarau/ }).click();
  await expect(page.getByText("Avis d'imposition").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Télécharger le dossier" })).toHaveCount(0);
  await page.getByRole("button", { name: /Avis d'imposition/ }).first().click();
  await expect(page.getByRole("button", { name: "Accepter" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Télécharger/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});
