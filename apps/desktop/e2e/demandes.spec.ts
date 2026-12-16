import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, randomSiret, sentEmails, signupViaApi, watchErrors } from "./support.js";

/*
 * T4.1 étape 2a — dirigeant : lien de demande activé (raison sociale + SIRET exigés), un client remplit la page publique,
 * la demande arrive « Prête », coordonnées vérifiées, devis préparé ; un email collé est lu par l'assistant (simulé).
 */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T4.1-2a";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });
const randomIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

async function ok(p: Promise<{ ok(): boolean; status(): number }>, what: string) {
  const r = await p;
  if (!r.ok()) throw new Error(`${what} : ${r.status()}`);
}

async function catalogViaApi(request: APIRequestContext, headers: Record<string, string>) {
  await ok(
    request.put(`${API}/planning/settings`, {
      headers,
      data: {
        rules: { bufferMinutes: 0, noticeDays: 0, parallelJobs: 1, defaultDurationMinutes: 60, breakStart: null, breakEnd: null },
        workDays: ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"],
        workHours: { start: "07:00", end: "21:00" },
      },
    }),
    "horaires",
  );
  await ok(
    request.post(`${API}/catalog`, {
      headers,
      data: { kind: "PRESTATION", label: "Pose de parquet", reference: null, unit: "M2", unitPriceCents: 3_500, vatCategory: "NORMAL", purchasePriceCents: null, onRequestLink: true, durationMinutes: 15 },
    }),
    "prestation",
  );
  // Article non proposé sur la page : il ne doit pas y apparaître.
  await ok(
    request.post(`${API}/catalog`, { headers, data: { kind: "ARTICLE", label: "Colle secrète", reference: null, unit: "PIECE", unitPriceCents: 900, vatCategory: "NORMAL", purchasePriceCents: null } }),
    "article caché",
  );
}

test("lien activé, demande du client par la page publique → « Prête », coordonnées vérifiées, devis préparé ; email collé lu", async ({ page, request, browser }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await catalogViaApi(request, headers);
  await page.reload();

  // Accueil → Demandes (vide) → Mon lien de demande : sans SIRET, le lien n'est pas activé.
  await page.getByRole("button", { name: "Demandes" }).click();
  await expect(page.getByRole("heading", { name: "Demandes" })).toBeVisible();
  await expect(page.getByText("Aucune demande pour l'instant.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Mon lien de demande" }).click();
  await expect(page.getByRole("heading", { name: "Mon lien de demande" })).toBeVisible();
  await page.getByRole("button", { name: "Activer mon lien" }).click();
  await expect(page.getByText(/Complétez d'abord la raison sociale et le SIRET/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Compléter mon entreprise" })).toBeVisible();

  // SIRET complété (par l'API, l'écran d'entreprise est déjà couvert ailleurs) → lien activé.
  await ok(
    request.put(`${API}/company/identity`, {
      headers,
      data: { siret: randomSiret(), legalName: "Menuiserie Paul", addressLine1: "1 rue du Bois", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" },
    }),
    "identité",
  );
  await page.reload();
  await page.getByRole("button", { name: "Demandes" }).click();
  await page.getByRole("button", { name: "Mon lien de demande" }).click();
  await page.getByRole("button", { name: "Activer mon lien" }).click();
  const linkBox = page.getByLabel("Votre lien");
  await expect(linkBox).toHaveText(/\/demande#[A-Za-z0-9_-]{20,}$/);
  const url = (await linkBox.innerText()).trim();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await page.locator("main").innerText()).not.toMatch(/\bURL\b/);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-01-lien");

  // Le client ouvre la page (autre navigateur, autre adresse IP) et envoie sa demande.
  const client = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const pub = await client.newPage();
  const pubErrors = watchErrors(pub);
  await pub.goto(url);
  await expect(pub.getByRole("heading", { name: "Votre demande" })).toBeVisible();
  await expect(pub.getByText("Menuiserie Paul", { exact: false }).first()).toBeVisible();
  await expect(pub.getByText(/Vos coordonnées sont transmises à Menuiserie Paul pour répondre à votre demande ; vos précisions peuvent être lues par un outil automatique hébergé en Europe et sont gardées 12 mois au plus sans suite\./)).toBeVisible();
  await expect(pub.getByText("Colle secrète")).toHaveCount(0);
  await pub.getByRole("checkbox", { name: "Pose de parquet" }).check();
  await pub.getByLabel(/^Quantité pour Pose de parquet/).fill("12");
  await pub.getByLabel("Nom").fill("Claire Martin");
  await pub.getByLabel("Téléphone").fill("06 12 34 56 78");
  await pub.getByLabel("Email").fill("claire.martin@exemple.fr");
  await pub.getByLabel("Adresse (facultatif)").fill("4 rue des Lilas 69003 Lyon");
  await shot(pub, "client-01-page");
  await pub.waitForTimeout(3_200); // un humain met plus de 3 s à remplir la page
  await pub.getByRole("button", { name: "Envoyer ma demande" }).click();
  await expect(pub.getByText("Merci, votre demande est bien arrivée chez Menuiserie Paul.")).toBeVisible();
  await shot(pub, "client-02-merci");
  expect(pubErrors).toEqual([]);
  await client.close();

  // Côté dirigeant : la demande est « Prête », avec un créneau proposé.
  await page.getByRole("button", { name: "Retour" }).click();
  await expect(page.getByRole("heading", { name: "Demandes" })).toBeVisible();
  const row = page.getByRole("button", { name: /Claire Martin/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Prête");
  await shot(page, "desktop-02-liste");
  await row.click();
  await expect(page.getByRole("heading", { name: "Claire Martin" })).toBeVisible();
  await expect(page.getByText("Par votre lien de demande")).toBeVisible();
  await expect(page.getByText(/Pose de parquet : 12/)).toBeVisible();
  await expect(page.getByText(/Devis prêt à préparer · créneau proposé /)).toBeVisible();
  await expect(page.getByText("(à vérifier)")).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-03-fiche");

  // Coordonnées vérifiées, puis devis préparé ; « Retour » depuis le devis ramène à la demande.
  await page.getByRole("button", { name: "Vérifier les coordonnées" }).click();
  await page.getByRole("button", { name: "Enregistrer les coordonnées" }).click();
  await expect(page.getByText("(à vérifier)")).toHaveCount(0);
  await page.getByRole("button", { name: "Préparer le devis" }).click();
  await expect(page.getByText("Pose de parquet").first()).toBeVisible();
  // 12 m² à 15 min le m² : 3 h proposées, pas toute la journée.
  await expect(page.getByLabel("Note pour le client (facultatif)")).toHaveValue(/^Créneau possible : .+, de \d+ h \d{2} à \d+ h \d{2}\.$/);
  await shot(page, "desktop-04-devis");
  await page.getByRole("button", { name: "Retour à la demande" }).click();
  await expect(page.getByRole("heading", { name: "Claire Martin" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ouvrir le devis" })).toBeVisible();

  // Email collé : lu par l'assistant (simulé), coordonnées proposées à vérifier.
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await page.getByRole("button", { name: "Coller un email" }).click();
  await page.getByLabel("Texte de l'email reçu").fill("Bonjour, je voudrais faire poser du parquet dans mon salon (20 m2) le mois prochain. Merci, Jean Dupont, 06 98 76 54 32");
  await shot(page, "desktop-05-coller");
  await page.getByRole("button", { name: "Lire ce texte" }).click();
  await expect(page.getByText("Email collé")).toBeVisible();
  await expect(page.getByText("Timbak lit la demande…")).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByRole("region", { name: "Ce que Timbak a compris" })).toBeVisible();
  // « À préciser » : le devis reste possible (bouton secondaire), jamais bloqué.
  await expect(page.getByText("À préciser").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Préparer le devis" })).toBeVisible();
  await shot(page, "desktop-06-colle-lu");
  await page.getByRole("button", { name: "Préparer le devis" }).click();
  await expect(page.getByRole("heading", { name: "Nouveau devis" })).toBeVisible();
  await page.getByRole("button", { name: "Retour à la demande" }).click();
  await expect(page.getByRole("button", { name: "Ouvrir le devis" })).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  // Seule erreur attendue : le 412 du premier essai d'activation sans SIRET.
  expect(errors.filter((e) => !e.includes("status of 412"))).toEqual([]);
  expect(errors.filter((e) => e.includes("status of 412"))).toHaveLength(1);
});

const BREVO = { authorization: "Bearer dev-uniquement-jeton-brevo-entrant-32o" };

/** Demande envoyée par la page publique du lien, sans navigateur (la page elle-même est couverte plus haut). */
async function linkRequestViaApi(request: APIRequestContext, url: string, contact: { name: string; email: string }, itemLabel: string, qty: string) {
  const token = url.split("#")[1]!;
  const h = { "x-demande-token": token, "x-forwarded-for": randomIp() };
  const form = await request.get(`${API}/demande/formulaire`, { headers: h });
  if (!form.ok()) throw new Error(`formulaire : ${form.status()}`);
  const view = (await form.json()) as { issuedAt: string; items: { id: string; label: string }[] };
  const item = view.items.find((i) => i.label === itemLabel)!;
  await new Promise((r) => setTimeout(r, 3_200));
  await ok(request.post(`${API}/demande/envoi`, { headers: h, data: { name: contact.name, email: contact.email, items: [{ itemId: item.id, qty }], when: "ASAP", trap: "", issuedAt: view.issuedAt } }), "envoi du formulaire");
}

test("adresse de transfert : email transféré reçu, question posée au client ; réponse avec créneau, créneau pris → créneau suivant", async ({ page, request }) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  const adminEmail = await signupViaApi(page, request, "Lucie");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await catalogViaApi(request, headers);
  await ok(
    request.put(`${API}/company/identity`, {
      headers,
      data: { siret: randomSiret(), legalName: "Parquets Lucie", addressLine1: "2 rue du Chêne", addressLine2: null, postalCode: "69002", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" },
    }),
    "identité",
  );
  await page.reload();

  // Mon adresse de transfert : créée, avec le pas à pas ; une adresse pro ajoutée.
  await page.getByRole("button", { name: "Demandes" }).click();
  await page.getByRole("button", { name: "Mon adresse de transfert" }).click();
  await expect(page.getByRole("heading", { name: "Mon adresse de transfert" })).toBeVisible();
  await page.getByRole("button", { name: "Créer mon adresse" }).click();
  const box = page.getByLabel("Votre adresse de transfert");
  await expect(box).toHaveText(/^demandes-[a-z0-9]{20}@demandes\.timbak\.test$/);
  const address = (await box.innerText()).trim();
  await page.getByLabel("Adresse autorisée 1").fill("Secretariat@Exemple.fr ");
  await page.getByRole("button", { name: "Enregistrer les adresses" }).click();
  await expect(page.getByText("Adresses enregistrées.")).toBeVisible();
  await expect(page.getByLabel("Adresse autorisée 1")).toHaveValue("secretariat@exemple.fr");
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-07-adresse");

  // Brevo (simulé) transmet l'email transféré par la dirigeante ; sans le jeton : refusé.
  const mail = (from: string, id: string) => ({
    items: [
      {
        MessageId: `<${id}@exemple.fr>`,
        From: { Address: from, Name: "Lucie" },
        To: [{ Address: address, Name: null }],
        Recipients: [address],
        Subject: "Tr: Parquet",
        RawTextBody: "---------- Message transféré ----------\nDe : Jean Dupont <jean.dupont@exemple.fr>\nBonjour, je voudrais refaire le parquet de ma chambre. Jean",
        RawHtmlBody: null,
        SpamScore: 0.4,
        Attachments: [],
      },
    ],
  });
  expect((await request.post(`${API}/webhooks/brevo/inbound`, { data: mail(adminEmail, "sans-jeton") })).status()).toBe(401);
  await ok(request.post(`${API}/webhooks/brevo/inbound`, { headers: BREVO, data: mail(adminEmail, `a-${Date.now()}`) }), "réception Brevo");
  // Expéditeur inconnu : écarté sans le dire (200 pour Brevo), rien n'arrive.
  await ok(request.post(`${API}/webhooks/brevo/inbound`, { headers: BREVO, data: mail("inconnu@ailleurs.fr", `b-${Date.now()}`) }), "expéditeur inconnu");

  // Accueil : une carte « 1 nouvelle demande », sans pastille rouge.
  await page.getByRole("button", { name: "Retour" }).click();
  await page.getByRole("button", { name: "Retour à l'accueil" }).click();
  await expect(page.getByText("1 nouvelle demande")).toBeVisible();
  await shot(page, "desktop-08-accueil");
  await page.getByText("1 nouvelle demande").locator("..").getByRole("button", { name: "Voir" }).click();
  await expect(page.getByRole("heading", { name: "Demandes" })).toBeVisible();
  await page.getByRole("button", { name: /transféré|Jean Dupont/ }).first().click();
  await expect(page.getByText("Email transféré")).toBeVisible();
  await expect(page.getByText("Timbak lit la demande…")).toHaveCount(0, { timeout: 60_000 });

  // Email du client vérifié par la dirigeante, puis [Poser la question] : texte retouché avant « À valider ».
  await page.getByRole("button", { name: "Vérifier les coordonnées" }).click();
  await page.getByLabel("Nom").fill("Jean Dupont");
  await page.getByLabel("Email").fill("jean.dupont@exemple.fr");
  await page.getByRole("button", { name: "Enregistrer les coordonnées" }).click();
  await expect(page.getByText("(à vérifier)")).toHaveCount(0);
  const askOrReply = page.getByRole("button", { name: /^(Poser la question|Répondre au client)$/ }).first();
  await askOrReply.click();
  await expect(page.getByRole("heading", { name: "Réponse au client" })).toBeVisible();
  await expect(page.getByText("Pour : Jean Dupont — jean.dupont@exemple.fr")).toBeVisible();
  const textBox = page.getByLabel("Texte");
  await expect(textBox).toHaveValue(/^Bonjour Jean Dupont,\n\nMerci pour votre demande\./);
  await expect(textBox).not.toHaveValue(/€/);
  await textBox.fill(`${await textBox.inputValue()}\n\nPS : je passe dans votre quartier jeudi.`);
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  await shot(page, "desktop-09-question");
  await page.getByRole("button", { name: "Mettre à valider" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant envoi" })).toBeVisible();
  await expect(page.getByText("PS : je passe dans votre quartier jeudi.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ajuster" })).toHaveCount(0);
  // Serveur réutilisé d'un passage à l'autre : on compte à partir de maintenant.
  const jeanBefore = (await sentEmails()).filter((m) => m.to === "jean.dupont@exemple.fr").length;
  await page.getByRole("button", { name: "Valider et envoyer" }).click();
  await expect.poll(async () => (await sentEmails()).filter((m) => m.to === "jean.dupont@exemple.fr" && m.text.includes("PS : je passe")).length - jeanBefore, { timeout: 30_000 }).toBe(1);

  // Demande par le lien avec email : [Répondre au client] propose le créneau calculé.
  const link = (await (await request.post(`${API}/requests/link/renew`, { headers })).json()) as { url: string };
  await linkRequestViaApi(request, link.url, { name: "Emma Roux", email: "emma.roux@exemple.fr" }, "Pose de parquet", "4");
  await page.goto("/");
  await page.getByRole("button", { name: "Demandes" }).click();
  await page.getByRole("button", { name: /Emma Roux/ }).click();
  await page.getByRole("button", { name: "Vérifier les coordonnées" }).click();
  await page.getByRole("button", { name: "Enregistrer les coordonnées" }).click();
  await expect(page.getByText("(à vérifier)")).toHaveCount(0);
  await shot(page, "desktop-10-fiche-repondre");
  await page.getByRole("button", { name: "Répondre au client" }).click();
  await expect(page.getByText(/^Créneau proposé : /)).toBeVisible();
  await expect(page.getByLabel("Texte")).toHaveValue(/Je vous propose le .+ à \d+ h \d{2}\./);
  await shot(page, "desktop-11-reponse");
  await page.getByRole("button", { name: "Mettre à valider" }).click();
  await expect(page.getByRole("heading", { name: "Vérifier avant envoi" })).toBeVisible();
  await expect(page.getByText("Créneau proposé :")).toBeVisible();
  await shot(page, "desktop-12-verifier");

  // Le créneau est pris entre-temps (chantier ajouté) : 409 → [Proposer le créneau suivant] → nouveau texte à relire.
  const actions = (await (await request.get(`${API}/actions`, { headers })).json()) as { toApprove: { kind: string; payload: { to: string; slot: { date: string; debut: string } | null } }[] };
  const slot = actions.toApprove.find((a) => a.kind === "REQUEST_REPLY" && a.payload.to === "emma.roux@exemple.fr")!.payload.slot!;
  await ok(request.post(`${API}/missions`, { headers, data: { title: "Autre chantier", steps: [], assignees: [], scheduledOn: slot.date, startTime: slot.debut, durationMinutes: 60 } }), "chantier");
  await page.getByRole("button", { name: "Valider et envoyer" }).click();
  await expect(page.getByText("Ce créneau vient d'être pris.")).toBeVisible();
  await shot(page, "desktop-13-creneau-pris");
  await page.getByRole("button", { name: "Proposer le créneau suivant" }).click();
  await expect(page.getByRole("heading", { name: "Réponse au client" })).toBeVisible();
  await expect(page.getByText(/Nouveau créneau proposé : /)).toBeVisible();
  await expect(page.getByLabel("Texte")).not.toHaveValue(new RegExp(`à ${Number(slot.debut.slice(0, 2))} h ${slot.debut.slice(3)}\\.`));
  await page.getByRole("button", { name: "Mettre à valider" }).click();
  const emmaBefore = (await sentEmails()).filter((m) => m.to === "emma.roux@exemple.fr").length;
  await page.getByRole("button", { name: "Valider et envoyer" }).click();
  await expect.poll(async () => (await sentEmails()).filter((m) => m.to === "emma.roux@exemple.fr").length - emmaBefore, { timeout: 30_000 }).toBe(1);
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  // Seule erreur attendue : le 409 du créneau pris.
  expect(errors.filter((e) => !e.includes("status of 409"))).toEqual([]);
});
