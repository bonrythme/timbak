import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, sentQuoteEmails, signedQuoteViaApi, signupViaApi, watchErrors } from "./support.js";

const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T2.2";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

async function openSignedQuote(page: Page, number: string) {
  await page.getByRole("button", { name: "Mes devis" }).click();
  await page.getByRole("button", { name: new RegExp(number) }).click();
  await expect(page.getByRole("heading", { name: `Devis ${number}` })).toBeVisible();
}

test("envoyer un devis signé : texte proposé, [Annuler] sans envoi, puis envoi du PDF exact et « Envoyé le »", async ({ page, request }) => {
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const q = await signedQuoteViaApi(page, request, { clientEmail: null });
  await page.reload();
  await openSignedQuote(page, q.number);

  await page.getByRole("button", { name: "Envoyer au client" }).click();
  await expect(page.getByRole("heading", { name: `Envoyer le devis ${q.number}` })).toBeVisible();
  await expect(page.getByLabel("Objet")).toHaveValue(`Devis ${q.number} — Menuiserie Paul`);
  await expect(page.getByLabel("Message")).toHaveValue(new RegExp(`devis n° ${q.number} d'un montant de 226,80 € TTC`));
  await expect(page.getByText(`Devis-${q.number}.pdf`)).toBeVisible();
  await expect(page.getByText("226,80 € TTC", { exact: true })).toBeVisible();

  // Client sans email : l'adresse est obligatoire.
  await page.getByRole("button", { name: "Envoyer", exact: true }).click();
  await expect(page.getByText("Indiquez une adresse email valide pour le client.")).toBeVisible();
  await page.getByLabel(/^Pour/).fill("payet@exemple.fr");
  await expect(page.getByRole("checkbox", { name: "Enregistrer cette adresse sur la fiche du client" })).toBeChecked();
  await page.getByLabel("Message").fill("Bonjour Madame Payet,\nVoici votre devis.");
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "envoi-01-ecran");

  // [Annuler] : rien ne part, l'écran revient rempli à l'identique, rien dans « À valider ».
  const before = (await sentQuoteEmails()).length;
  await page.getByRole("button", { name: "Envoyer", exact: true }).click();
  await expect(page.getByText("Envoi du devis programmé")).toBeVisible();
  await expect(page.getByText("Envoi au client en cours…")).toBeVisible();
  await page.getByRole("button", { name: "Annuler" }).click();
  await expect(page.getByText("Envoi annulé : rien n'est parti.")).toBeVisible();
  await expect(page.getByLabel("Message")).toHaveValue("Bonjour Madame Payet,\nVoici votre devis.");
  await expect(page.getByLabel(/^Pour/)).toHaveValue("payet@exemple.fr");
  await page.waitForTimeout(6000);
  expect((await sentQuoteEmails()).length).toBe(before);
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const actions = await (await request.get(`${API}/actions`, { headers: { authorization: `Bearer ${token}` } })).json();
  expect(actions.toApprove).toEqual([]);

  // Envoi pour de bon : le PDF joint est exactement celui du devis signé.
  await page.getByRole("button", { name: "Envoyer", exact: true }).click();
  await expect(page.getByText("Envoi du devis programmé")).toBeVisible();
  await shot(page, "envoi-02-bandeau");
  await expect(page.getByText(/^Envoyé le \d{2}\/\d{2}\/\d{4} à \d{2}:\d{2} à payet@exemple\.fr$/)).toBeVisible({ timeout: 15_000 });
  const sent = (await sentQuoteEmails()).filter((m) => m.to === "payet@exemple.fr").at(-1)!;
  const pdf = await request.get(`${API}/quotes/${q.id}/pdf`, { headers: { authorization: `Bearer ${token}` } });
  expect(sent.attachments).toEqual([{ name: `Devis-${q.number}.pdf`, sha256: createHash("sha256").update(await pdf.body()).digest("hex") }]);
  // L'adresse a été enregistrée sur la fiche du client.
  const clients = await (await request.get(`${API}/clients`, { headers: { authorization: `Bearer ${token}` } })).json();
  expect(clients.clients[0].email).toBe("payet@exemple.fr");
  await shot(page, "envoi-03-envoye");
  expect(errors).toEqual([]);
});
