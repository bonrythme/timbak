import { mkdirSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, folderReminderPassAfter, finishOnboardingViaApi, FORBIDDEN_WORDS, randomSiret, sentEmails, signedQuoteViaApi, signupViaApi, testPdf, watchErrors } from "./support.js";

/*
 * T3.3 étape 2 (PR 2a) — dossiers administratifs : liste de pièces liée à une prestation, dossier ouvert à l'accord du
 * devis, lien envoyé par email (bandeau 5 s), dépôt par le client sans compte (photo + PDF), avis de l'assistant,
 * accepter / faire refaire, nouveau lien = l'ancien ne marche plus. Aucun hôte extérieur, aucune erreur de console.
 */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T3.3-etape2a";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });
const NO_JARGON = /\b(OCR|IA|LLM|transcription|conforme|jeton|token|HMAC|empreinte)\b/i;

/** Photo de test (JPEG) dessinée par le navigateur. */
async function photoJpeg(page: Page, w: number, h: number): Promise<Buffer> {
  const b64 = await page.evaluate(
    ([w, h]) => {
      const c = document.createElement("canvas");
      c.width = w!;
      c.height = h!;
      const g = c.getContext("2d")!;
      for (let i = 0; i < 40; i++) {
        g.fillStyle = `hsl(${i * 9}, 60%, ${30 + (i % 5) * 10}%)`;
        g.fillRect((i * w!) / 40, 0, w! / 40, h!);
      }
      g.fillStyle = "#fff";
      g.font = "80px sans-serif";
      g.fillText("Compteur 12345", 100, h! / 2);
      return c.toDataURL("image/jpeg", 0.95).split(",")[1]!;
    },
    [w, h],
  );
  return Buffer.from(b64, "base64");
}

async function deposit(client: Page, piece: string, button: RegExp, file: { name: string; mimeType: string; buffer: Buffer }) {
  const card = client.locator("li").filter({ has: client.getByRole("heading", { name: piece }) });
  const chooser = client.waitForEvent("filechooser");
  await card.getByRole("button", { name: button }).click();
  await (await chooser).setFiles(file);
  await expect(client.getByText(/^Merci, c'est reçu\./)).toBeVisible({ timeout: 15_000 });
}

test("dossier administratif : liste liée, accord du devis, lien envoyé, dépôt du client, avis, accepter, faire refaire, nouveau lien", async ({ page, request, browser }) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  const hosts = new Set<string>();
  page.on("request", (r) => /^https?:/.test(r.url()) && hosts.add(new URL(r.url()).host));

  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const headers = { authorization: `Bearer ${token}` };
  // Lien de dépôt : raison sociale et SIRET obligatoires.
  const id = await request.put(`${API}/company/identity`, {
    headers,
    data: { siret: randomSiret(), legalName: "Menuiserie Paul", addressLine1: "1 rue du Bois", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" },
  });
  expect(id.ok()).toBe(true);
  const q = await signedQuoteViaApi(page, request, { clientEmail: "payet@exemple.fr" });
  await page.reload();

  // 1. Liste de pièces liée à la prestation « Pose de radiateur ».
  await page.getByRole("button", { name: "Dossiers administratifs" }).click();
  await expect(page.getByRole("heading", { name: "Dossiers administratifs" })).toBeVisible();
  await page.getByRole("button", { name: "Mes listes de pièces" }).click();
  await expect(page.getByText("Exemple à adapter").first()).toBeVisible();
  await page.getByRole("button", { name: "Nouvelle liste" }).click();
  await page.getByLabel("Nom de la liste").fill("Dossier de pose");
  await page.getByRole("textbox", { name: "Pièce 1", exact: true }).fill("Avis d'imposition");
  await page.getByRole("button", { name: "Ajouter une pièce" }).click();
  await page.getByRole("textbox", { name: "Pièce 2", exact: true }).fill("Photo du compteur à vérifier");
  await page.getByRole("region", { name: "Pièce 2" }).getByLabel("Format accepté").selectOption("PHOTO");
  await page.getByRole("checkbox", { name: "Pose de radiateur" }).click();
  expect(await page.locator("main").innerText()).not.toMatch(NO_JARGON);
  await shot(page, "desktop-01-listes");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Liste enregistrée.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Dossier de pose/ })).toContainText("2 pièces · 1 prestation liée");

  // 2. Accord du devis : le dossier s'ouvre seul.
  await page.getByRole("button", { name: "Retour" }).click();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: new RegExp(q.number) }).click();
  await page.getByRole("button", { name: "Le client a accepté" }).click();
  await expect(page.getByText("Dossier administratif ouvert.")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Voir le dossier" }).click();
  await expect(page.getByRole("heading", { name: "Dossier de pose" })).toBeVisible();
  await expect(page.getByText("Pas encore de lien pour votre client.")).toBeVisible();
  await expect(page.locator('main [data-variant="primary"]')).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Envoyer le lien au client" })).toHaveAttribute("data-variant", "primary");

  // 3. Envoi du lien : texte exact, repère du lien, bandeau 5 s ; l'email part avec l'adresse de la page.
  await page.getByRole("button", { name: "Envoyer le lien au client" }).click();
  await expect(page.getByRole("heading", { name: "Envoyer le lien au client" })).toBeVisible();
  await expect(page.getByLabel(/^Pour/)).toHaveValue("payet@exemple.fr");
  await expect(page.getByLabel("Message")).toHaveValue(/\[lien du dossier\]/);
  await expect(page.getByRole("region", { name: "Pièces demandées" })).toContainText("Avis d'imposition");
  expect(await page.locator("main").innerText()).not.toMatch(NO_JARGON);
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-04-envoi-lien");
  const before = (await sentEmails()).length;
  await page.getByRole("button", { name: "Envoyer", exact: true }).click();
  await expect(page.getByText("Envoi du lien programmé")).toBeVisible();
  // Un autre parcours lancé en même temps peut envoyer ses propres emails : on cherche celui de la cliente.
  await expect.poll(async () => (await sentEmails()).slice(before).filter((m) => m.to === "payet@exemple.fr").length, { timeout: 20_000 }).toBe(1);
  const mail = (await sentEmails()).slice(before).find((m) => m.to === "payet@exemple.fr")!;
  const url = /http:\/\/localhost:3000\/depot#[A-Za-z0-9_-]{43}/.exec(mail.text)?.[0];
  expect(url).toBeTruthy();
  expect(mail.text).not.toContain("[lien du dossier]");

  // 4-5. Le client, sans session, dans un contexte neuf : photo et PDF déposés.
  const ctx = await browser.newContext();
  const client = await ctx.newPage();
  const clientErrors = watchErrors(client);
  const clientHosts = new Set<string>();
  client.on("request", (r) => /^https?:/.test(r.url()) && clientHosts.add(new URL(r.url()).host));
  await client.goto(url!);
  await expect(client.getByRole("heading", { name: "Dossier : Dossier de pose" })).toBeVisible();
  await expect(client.getByText("Demandé par Menuiserie Paul")).toBeVisible();
  await expect(client.getByText(/outil automatique hébergé en Europe/)).toBeVisible();
  await deposit(client, "Avis d'imposition", /Choisir un fichier/, { name: "avis.pdf", mimeType: "application/pdf", buffer: testPdf([{ text: "Avis d'imposition 2026" }]) });
  await deposit(client, "Photo du compteur à vérifier", /Prendre une photo/, { name: "compteur.jpg", mimeType: "image/jpeg", buffer: await photoJpeg(client, 2000, 1500) });
  await expect(client.getByText("Merci, c'est reçu. Tout est déposé. Merci !")).toBeVisible();

  // 6. Avis de l'assistant, accepter une pièce, en faire refaire une.
  await page.reload();
  await page.getByRole("button", { name: "Dossiers administratifs" }).click();
  await page.getByRole("button", { name: /Dossier de pose/ }).click();
  await expect(page.getByRole("button", { name: /Avis d'imposition/ })).toContainText("Semble bon", { timeout: 20_000 });
  await expect(page.getByRole("button", { name: /Photo du compteur/ })).toContainText("À vérifier", { timeout: 20_000 });
  await shot(page, "desktop-02-dossier");
  await page.getByRole("button", { name: /Avis d'imposition/ }).click();
  await expect(page.getByText("Simple avis automatique : c'est vous qui décidez.")).toBeVisible();
  await page.waitForFunction(() => {
    const c = document.querySelector("canvas");
    return !!c && c.width > 0;
  });
  await expect(page.locator('main [data-variant="primary"]')).toHaveCount(1);
  expect(await page.locator("main").innerText()).not.toMatch(NO_JARGON);
  await shot(page, "desktop-03-piece");
  await page.getByRole("button", { name: "Accepter", exact: true }).click();
  await expect(page.getByText("Pièce acceptée.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Avis d'imposition/ })).toContainText("Acceptée");
  // Une pièce acceptée n'est jamais une impasse : on peut encore la faire refaire (revue Fable).
  await page.getByRole("button", { name: /Avis d'imposition/ }).click();
  await expect(page.getByRole("button", { name: "Faire refaire" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Accepter", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Retour au dossier" }).click();
  await page.getByRole("button", { name: /Photo du compteur/ }).click();
  await expect(page.getByRole("img", { name: /Photo du compteur à vérifier, fichier 1/ })).toBeVisible();
  await page.getByRole("button", { name: "Faire refaire" }).click();
  await page.getByLabel("Ce qu'il faut refaire (votre client le verra)").fill("Le compteur doit être entier sur la photo.");
  await page.getByRole("button", { name: "Demander à refaire" }).click();
  await expect(page.getByRole("button", { name: /Photo du compteur/ })).toContainText("À refaire");

  await client.reload();
  const redo = client.locator("li").filter({ has: client.getByRole("heading", { name: "Photo du compteur à vérifier" }) });
  await expect(redo).toContainText("À refaire : Le compteur doit être entier sur la photo.");
  await expect(client.locator("li").filter({ has: client.getByRole("heading", { name: "Avis d'imposition" }) })).toContainText("Reçue et acceptée");

  // Export du dossier (tâche 11) : une archive avec le récapitulatif et les pièces.
  const [zip] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Télécharger le dossier" }).click()]);
  expect(zip.suggestedFilename()).toBe("Dossier - Dossier de pose.zip");
  const zipBytes = readFileSync((await zip.path())!);
  expect(zipBytes.subarray(0, 4).toString("latin1")).toBe("PK\x03\x04");
  expect(zipBytes.includes(Buffer.from("Récapitulatif.pdf"))).toBe(true);
  expect(zipBytes.includes(Buffer.from("01 - Avis d'imposition.pdf"))).toBe(true);
  await expect(page.getByText("Dossier téléchargé : les pièces et un récapitulatif.")).toBeVisible();

  // Signer une pièce PDF (tâche 12) : écran de pose habituel, la version signée revient dans la pièce acceptée.
  await page.getByRole("button", { name: /Avis d'imposition/ }).click();
  await page.getByRole("button", { name: "Signer ce document" }).click();
  const sheet = page.getByRole("button", { name: /^Page 1 sur/ });
  await expect(sheet).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("canvas")?.width ?? 0) > 0);
  const box = (await sheet.boundingBox())!;
  await sheet.click({ position: { x: box.width * 0.7, y: box.height * 0.85 } });
  await page.getByRole("button", { name: "Signer", exact: true }).click();
  await expect(page.getByText("Document signé : la version signée est dans la pièce.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /Avis d'imposition/ })).toContainText("Acceptée");
  await page.getByRole("button", { name: /Avis d'imposition/ }).click();
  await expect(page.getByText(/^Fichier 2 · Signée par vous/)).toBeVisible();
  await expect(page.getByText("Simple avis automatique : c'est vous qui décidez.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Recontrôler" })).toHaveCount(0);
  await page.waitForFunction(() => (document.querySelector("canvas")?.width ?? 0) > 0);
  await expect(page.getByText("Chargement…")).toHaveCount(0);
  await shot(page, "desktop-06-piece-signee");
  await page.getByRole("button", { name: "Retour au dossier" }).click();

  // Des pièces restent à refaire : le lien peut être renvoyé par email.
  await expect(page.getByRole("button", { name: "Renvoyer le lien par email" })).toBeVisible();

  // 7. Nouveau lien (après confirmation) : l'ancien ne marche plus.
  await page.getByRole("button", { name: "Nouveau lien" }).click();
  await expect(page.getByText("Créer un nouveau lien ? L'ancien lien ne marchera plus.")).toBeVisible();
  await page.getByRole("button", { name: "Oui, nouveau lien" }).click();
  await expect(page.getByText("Nouveau lien créé : l'ancien ne marche plus.")).toBeVisible();
  await client.reload();
  await expect(client.getByText(/Ce lien n'est plus valable/)).toBeVisible();
  await expect(client.getByRole("heading", { name: /Dossier :/ })).toBeHidden();

  // 7 bis. Couper le lien (confirmation) sans ranger le dossier ; « Nouveau lien » en recrée un, sans confirmation.
  await page.getByRole("button", { name: "Couper le lien" }).click();
  await expect(page.getByText("Couper le lien ? Votre client ne pourra plus déposer. Le dossier reste ouvert.")).toBeVisible();
  await page.getByRole("button", { name: "Oui, couper le lien" }).click();
  await expect(page.getByText("Lien coupé : votre client ne peut plus déposer.")).toBeVisible();
  await expect(page.getByText("Pas encore de lien pour votre client.")).toBeVisible();
  await expect(page.getByText("Ce dossier est rangé : le lien est coupé.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ranger" })).toBeVisible();
  await page.getByRole("button", { name: "Nouveau lien" }).click();
  await expect(page.getByText("Nouveau lien créé : l'ancien ne marche plus.")).toBeVisible();

  // 8. Retirer une pièce demande une confirmation ; elle reste visible dans « Pièces retirées ».
  await page.getByRole("button", { name: /Photo du compteur/ }).click();
  await page.getByRole("button", { name: "Retirer cette pièce du dossier" }).click();
  await expect(page.getByText("Retirer cette pièce du dossier ? Votre client ne la verra plus. Ses fichiers restent gardés ici.")).toBeVisible();
  await page.getByRole("button", { name: "Oui, retirer" }).click();
  await expect(page.getByText("Pièce retirée du dossier.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Pièces retirées" }).getByRole("button", { name: /Photo du compteur/ })).toBeVisible();
  await shot(page, "desktop-05-pieces-retirees");

  expect([...hosts].filter((h) => h !== "localhost:1420" && h !== "localhost:3000")).toEqual([]);
  expect([...clientHosts]).toEqual(["localhost:3000"]);
  expect(errors).toEqual([]);
  // Lien coupé : la page reçoit un 404 attendu (message affiché), rien d'autre.
  expect(clientErrors.filter((e) => !/404/.test(e))).toEqual([]);
  await ctx.close();
});

test("T3.3 PR 2b : dossier incomplet → rappel des pièces préparé à J+3, à valider par le dirigeant", async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  const email = await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const id = await request.put(`${API}/company/identity`, {
    headers,
    data: { siret: randomSiret(), legalName: "Menuiserie Paul", addressLine1: "1 rue du Bois", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" },
  });
  expect(id.ok()).toBe(true);
  const q = await signedQuoteViaApi(page, request, { clientEmail: "payet@exemple.fr" });
  expect((await request.post(`${API}/quotes/${q.id}/accept`, { headers })).ok()).toBe(true);
  const { clientId } = (await (await request.get(`${API}/quotes/${q.id}/mission-draft`, { headers })).json()) as { clientId: string };
  const listRes = await request.post(`${API}/piece-lists`, { headers, data: { name: "Pose", items: [{ label: "Avis d'imposition", instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] }], catalogItemIds: [] } });
  expect([listRes.status(), typeof clientId]).toEqual([201, "string"]);
  const list = (await listRes.json()) as { id: string };
  const folder = (await (await request.post(`${API}/folders`, { headers, data: { clientId, listIds: [list.id] } })).json()) as { id: string };
  expect((await request.post(`${API}/folders/${folder.id}/link`, { headers, data: {} })).status()).toBe(201);
  expect((await request.get(`${API}/folders/${folder.id}/link`, { headers })).ok()).toBe(true); // copié = partagé

  expect(folderReminderPassAfter(email, 2).prepared).toBe(0);
  expect(folderReminderPassAfter(email, 1).prepared).toBe(1);
  await page.reload();
  await expect(page.getByText("1 action à valider", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Voir" }).first().click();
  const label = /Rappel des pièces à Mme Payet/;
  await page.getByRole("button", { name: label }).click();
  await expect(page.getByText(/Avis d'imposition/).first()).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(NO_JARGON);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-08-rappel-pieces");
  expect(errors).toEqual([]);
});
