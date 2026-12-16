import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, createFieldUserViaApi, finishOnboardingViaApi, FORBIDDEN_WORDS, photoPng, sentQuoteEmails, signupViaApi, testPdf, watchErrors } from "./support.js";

/*
 * T3.3 étape 1 — signer un PDF venu d'ailleurs : import, pose par clic, bandeau de 5 s (annuler, quitter = rien n'est
 * posé), document signé, téléchargement, envoi par email validé, recommencer depuis l'original. Tout reste local :
 * aucune requête vers un autre hôte que l'application et l'API.
 */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T3.3-etape1";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const NO_JARGON = /\b(XFA|CropBox|MediaBox|SHA|empreinte|worker|CDN|pdf\.js|transcription)\b/i;

async function versionsOf(page: Page, request: import("@playwright/test").APIRequestContext, id: string) {
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  return ((await (await request.get(`${API}/documents/${id}`, { headers: { authorization: `Bearer ${token}` } })).json()) as { versions: { seq: number; baseSeq: number | null }[] }).versions;
}

test("signer un PDF importé : pose, annuler, signer, télécharger, envoyer, recommencer ; rien ne sort de l'application", async ({ page, request }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  const hosts = new Set<string>();
  page.on("request", (r) => hosts.add(new URL(r.url()).host));
  const workerUrls: string[] = [];
  page.on("worker", (w) => workerUrls.push(w.url()));

  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const headers = { authorization: `Bearer ${token}` };
  const png = (await photoPng(page, true)).toString("base64");
  expect((await request.put(`${API}/company/signature`, { headers, data: { imagePngBase64: png, source: "PHOTO" } })).ok()).toBe(true);
  await page.reload();

  // Import : nom proposé = nom du fichier.
  const original = testPdf([{ text: "Contrat de prestation" }, { text: "Conditions generales", rotate: 90 }]);
  await page.getByRole("button", { name: "Signer un document" }).click();
  await expect(page.getByRole("heading", { name: "Signer un document" })).toBeVisible();
  await page.getByTestId("choisir-pdf").setInputFiles({ name: "Contrat de prestation.pdf", mimeType: "application/pdf", buffer: original });
  await expect(page.getByLabel("Nom du document")).toHaveValue("Contrat de prestation");
  expect(await page.locator("main").innerText()).not.toMatch(NO_JARGON);
  await shot(page, "desktop-01-importer");
  await page.getByRole("button", { name: "Continuer" }).click();

  // Pose : clic au bas de la page 1, le cadre apparaît là.
  const sheet = page.getByRole("button", { name: "Page 1 sur 2" });
  await expect(sheet).toBeVisible();
  await expect(page.locator("canvas")).toBeVisible();
  await page.waitForFunction(() => {
    const c = document.querySelector("canvas");
    return !!c && c.width > 0;
  });
  const box = (await sheet.boundingBox())!;
  await sheet.click({ position: { x: box.width * 0.7, y: box.height * 0.85 } });
  const ghost = page.getByTestId("bloc-signature");
  await expect(ghost).toBeVisible();
  // Le clic a pu faire défiler l'écran : on remesure la page avant de comparer.
  const g = (await ghost.boundingBox())!;
  const after = (await sheet.boundingBox())!;
  expect(g.y + g.height / 2).toBeGreaterThan(after.y + after.height * 0.7);
  // Un seul principal : [Signer].
  await expect(page.locator('main [data-variant="primary"]')).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Signer", exact: true })).toHaveAttribute("data-variant", "primary");
  expect(await page.locator("main").innerText()).not.toMatch(NO_JARGON);
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  await shot(page, "desktop-02-pose");

  // Page 2 (tournée) : paraphe de toutes les pages ; le second bloc de la page 1 remplace le premier.
  await page.getByRole("button", { name: "Parapher toutes les pages" }).click();
  await expect(page.getByText(/2 blocs posés \(pages 1, 2\)/)).toBeVisible();
  await sheet.click({ position: { x: box.width * 0.3, y: box.height * 0.8 } });
  await expect(page.getByText(/2 blocs posés/)).toBeVisible();
  await expect(ghost).toHaveCount(1);

  const id = new URL(page.url()).searchParams.get("id") ?? ((await (await request.get(`${API}/documents`, { headers })).json()) as { id: string }[])[0]!.id;

  // [Annuler] pendant le bandeau : aucune version.
  await page.getByRole("button", { name: "Signer", exact: true }).click();
  await expect(page.getByText("Signature programmée")).toBeVisible();
  await page.getByRole("button", { name: /^Annuler/ }).click();
  await expect(page.getByText("Signature annulée : rien n'a été posé.")).toBeVisible();
  await page.waitForTimeout(5500);
  expect(await versionsOf(page, request, id)).toHaveLength(1);

  // Signer : après 5 s, écran du document signé.
  await page.getByRole("button", { name: "Signer", exact: true }).click();
  await expect(page.getByText("Document signé. L'original est gardé tel quel.")).toBeVisible({ timeout: 15_000 });
  expect((await versionsOf(page, request, id)).map((v) => v.seq)).toEqual([0, 1]);
  await expect(page.getByText(/^Version 1 · 2 blocs · /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Envoyer par email" })).toHaveAttribute("data-variant", "primary");
  await expect(page.locator("canvas")).toBeVisible();
  await shot(page, "desktop-03-signe");

  // Télécharger : fichier signé, différent de l'original.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Télécharger", exact: true }).click()]);
  expect(download.suggestedFilename()).toBe("Contrat de prestation - signé.pdf");
  const signedBytes = readFileSync((await download.path())!);
  expect(signedBytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  expect(sha(signedBytes)).not.toBe(sha(original));

  // Envoyer par email : destinataire, texte et pièce jointe exacts ; part 5 s après.
  await page.getByRole("button", { name: "Envoyer par email" }).click();
  await page.getByLabel(/^Pour/).fill("client@exemple.fr");
  await expect(page.getByText("Contrat de prestation - signé.pdf")).toBeVisible();
  await expect(page.getByLabel("Message")).toHaveValue(/le document « Contrat de prestation », signé\./);
  await shot(page, "desktop-04-envoi");
  const before = (await sentQuoteEmails()).length;
  await page.getByRole("button", { name: "Envoyer", exact: true }).click();
  await expect(page.getByText("Envoi du document programmé")).toBeVisible();
  await expect.poll(async () => (await sentQuoteEmails()).length, { timeout: 20_000 }).toBe(before + 1);
  const sent = (await sentQuoteEmails()).at(-1)!;
  expect(sent.to).toBe("client@exemple.fr");
  expect(sent.attachments).toEqual([{ name: "Contrat de prestation - signé.pdf", sha256: sha(signedBytes) }]);
  // Le statut « Envoyé » et le message « Envoyé. » peuvent être visibles en même temps.
  await expect(page.getByText(/^Envoyé/).first()).toBeVisible({ timeout: 15_000 });

  // Quitter l'écran pendant le bandeau : rien n'est posé.
  await page.getByRole("button", { name: "Signer à un autre endroit" }).click();
  await expect(page.getByRole("button", { name: "Page 1 sur 2" })).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("canvas")?.width ?? 0) > 0);
  await page.getByRole("button", { name: "Page 1 sur 2" }).click({ position: { x: box.width * 0.2, y: box.height * 0.2 } });
  await page.getByRole("button", { name: "Signer", exact: true }).click();
  await expect(page.getByText("Signature programmée")).toBeVisible();
  // Le bandeau recouvre le bas de l'écran : on quitte au clavier, comme un retour arrière.
  await page.getByRole("button", { name: "Retour", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Page 1 sur 2" })).toHaveCount(0);
  await page.waitForTimeout(6000);
  expect(await versionsOf(page, request, id)).toHaveLength(2);

  // Recommencer depuis l'original : la nouvelle version part de l'original.
  await page.getByRole("button", { name: "Recommencer depuis l'original" }).click();
  await expect(page.getByRole("button", { name: "Page 1 sur 2" })).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("canvas")?.width ?? 0) > 0);
  await expect(page.getByTestId("bloc-signature")).toHaveCount(0);
  await page.getByRole("button", { name: "Page 1 sur 2" }).click({ position: { x: box.width * 0.5, y: box.height * 0.9 } });
  await page.getByRole("button", { name: "Signer", exact: true }).click();
  await expect(page.getByText("Document signé. L'original est gardé tel quel.")).toBeVisible({ timeout: 15_000 });
  expect((await versionsOf(page, request, id)).map((v) => [v.seq, v.baseSeq])).toEqual([
    [0, null],
    [1, 0],
    [2, 0],
  ]);

  // Liste : état en mots, puis [Ranger].
  await page.getByRole("button", { name: "Documents signés" }).click();
  await expect(page.getByRole("button", { name: /^Contrat de prestation/ })).toContainText("Signé");
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await page.getByRole("button", { name: "Ranger : Contrat de prestation" }).click();
  await expect(page.getByText("Document rangé.")).toBeVisible();
  await expect(page.getByText("Aucun document pour l'instant.")).toBeVisible();

  // Rien n'est allé ailleurs que vers l'application et l'API ; le worker est servi par l'application.
  // L'application est servie sur 1420 (développement) ou 1421 (construction sous la règle CSP, T4.3 1c).
  const appOrigin = new URL(page.url()).origin;
  expect([...hosts].sort()).toEqual([new URL(appOrigin).host, "localhost:3000"]);
  expect(workerUrls.length).toBeGreaterThan(0);
  for (const u of workerUrls) expect(u.startsWith(`${appOrigin}/`)).toBe(true);
  expect(errors).toEqual([]);
});

test("refus clairs : PDF protégé, pas un PDF ; salarié : pas d'entrée, 403", async ({ page, request }) => {
  const errors = watchErrors(page);
  const email = await signupViaApi(page, request, "Ines");
  await finishOnboardingViaApi(page, request);
  await page.getByRole("button", { name: "Signer un document" }).click();
  await page.getByTestId("choisir-pdf").setInputFiles({ name: "photo.pdf", mimeType: "application/pdf", buffer: Buffer.from("pas un pdf du tout") });
  await page.getByRole("button", { name: "Continuer" }).click();
  await expect(page.getByText("Ce fichier n'est pas un PDF.")).toBeVisible();
  await page.getByTestId("choisir-pdf").setInputFiles({ name: "gros.pdf", mimeType: "application/pdf", buffer: Buffer.concat([testPdf([{ text: "x" }]), Buffer.alloc(11 * 1024 * 1024)]) });
  await expect(page.getByText("Ce fichier dépasse 10 Mo.")).toBeVisible();

  const code = await createFieldUserViaApi(request, "Karim");
  void email;
  const field = ((await (await request.post(`${API}/auth/pair`, { data: { code } })).json()) as { token: string }).token;
  expect((await request.get(`${API}/documents`, { headers: { authorization: `Bearer ${field}` } })).status()).toBe(403);
  // Le 400 du fichier refusé est attendu (le navigateur le note) ; rien d'autre.
  expect(errors.filter((e) => !e.includes("status of 400"))).toEqual([]);
});

test("ce qui est ajouté sur le PDF (annotation, case remplie) se voit avant de signer", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Ines");
  await finishOnboardingViaApi(page, request);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const png = (await photoPng(page, true)).toString("base64");
  expect((await request.put(`${API}/company/signature`, { headers: { authorization: `Bearer ${token}` }, data: { imagePngBase64: png, source: "PHOTO" } })).ok()).toBe(true);
  await page.reload();
  await page.getByRole("button", { name: "Signer un document" }).click();
  await page.getByTestId("choisir-pdf").setInputFiles({ name: "Formulaire.pdf", mimeType: "application/pdf", buffer: testPdf([{ text: "Formulaire", note: true }]) });
  await page.getByRole("button", { name: "Continuer" }).click();
  await expect(page.getByRole("button", { name: "Page 1 sur 1" })).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("canvas")?.width ?? 0) > 0);
  // Centre du carré rouge (350 ; 450 en points, origine en bas à gauche) : il doit être peint.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const c = document.querySelector("canvas")!;
        const [r, g, b] = c.getContext("2d")!.getImageData(Math.round((c.width * 350) / 595), Math.round((c.height * (842 - 450)) / 842), 1, 1).data;
        return r! > 200 && g! < 60 && b! < 60;
      }),
    )
    .toBe(true);
  expect(errors).toEqual([]);
});
