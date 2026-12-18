import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { APIRequestContext, Page } from "@playwright/test";
import { OUTBOX } from "../playwright.config.js";

export const API = "http://localhost:3000";

/** Dernier code envoyé à cet email par l'API de développement (attend jusqu'à 5 s). */
export async function lastCodeFor(email: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const content = await readFile(OUTBOX, "utf8").catch(() => "");
    const mine = content
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { to: string; code: string })
      .filter((m) => m.to === email);
    if (mine.length > 0) return mine.at(-1)!.code;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Aucun code reçu pour ${email}`);
}

export const uniqueEmail = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;

/** Collecte les erreurs de console et de page. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(err.message));
  return errors;
}

/** Vérifie les règles d'accessibilité : boutons d'au moins 48 px de haut, texte d'au moins 16 px. */
export async function checkReadable(page: Page): Promise<{ smallButtons: string[]; smallText: string[] }> {
  return page.evaluate(() => {
    const smallButtons = [...document.querySelectorAll("button")]
      .filter((b) => b.getBoundingClientRect().height < 48)
      .map((b) => b.textContent ?? "");
    const smallText = [...document.querySelectorAll("p, label, button, input, h1")]
      .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
      .map((el) => el.textContent ?? "");
    return { smallButtons, smallText };
  });
}

/** Crée un dirigeant et un salarié par l'API ; renvoie le code d'accès du salarié. */
export async function createFieldUserViaApi(request: APIRequestContext, displayName: string): Promise<string> {
  const email = uniqueEmail("dirigeant");
  await request.post(`${API}/auth/signup`, { data: { organizationName: "Atelier Test", displayName: "Paul", email } });
  const verify = await request.post(`${API}/auth/login/verify`, { data: { email, code: await lastCodeFor(email) } });
  const { token } = (await verify.json()) as { token: string };
  const res = await request.post(`${API}/team/field-users`, {
    data: { displayName },
    headers: { authorization: `Bearer ${token}` },
  });
  return ((await res.json()) as { code: string }).code;
}

/** SIRET fictifs de l'annuaire simulé (apps/api/src/providers/sirene-fake.ts). */
export const FAKE_SIRETS = { plombierReunion: "99900000100019", boutiqueMetropole: "99900000200017", masque: "99900000300015" } as const;

/** Mots qui ne doivent jamais apparaître à l'écran (CLAUDE.md §7). */
export const FORBIDDEN_WORDS = /\b(SIRENE|Sirene|NAF|API|RLS|OCR|Factur-X|DSP2|BIC)\b/;

/** Crée un compte dirigeant et connecte la page ; s'arrête au premier écran du parcours d'inscription. */
/**
 * Donne à la page une adresse réseau fictive à elle (en-tête du proxy, l'API e2e tourne avec TRUST_PROXY=1) pour toutes
 * les routes de connexion : la suite complète reste sous le plafond d'essais par adresse, qui n'est pas affaibli pour les
 * tests (cause du parcours Desktop instable du 15/12 : « Trop d'essais » après une vingtaine d'inscriptions).
 */
export async function ownAddress(page: Page): Promise<void> {
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  await page.route("**/auth/**", (route) => route.continue({ headers: { ...route.request().headers(), "x-forwarded-for": ip } }));
}

/**
 * Quitte la session du navigateur sans course : la page en cours est d'abord fermée (about:blank), sinon un appel encore
 * en vol de l'ancienne page part sans jeton et laisse une erreur 401 dans la console.
 */
export async function leaveSession(page: Page): Promise<void> {
  await page.goto("about:blank");
  await page.goto("/");
  await page.evaluate(() => window.localStorage.clear());
  await page.goto("about:blank");
  await page.goto("/");
}

export async function signupAndLogin(page: Page, name: string, email = uniqueEmail(name.toLowerCase())): Promise<string> {
  await ownAddress(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await page.getByLabel("Nom de votre entreprise").fill(`Entreprise de ${name}`);
  await page.getByLabel("Votre prénom").fill(name);
  await page.getByLabel("Votre email").fill(email);
  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await page.getByLabel("Code reçu par email").fill(await lastCodeFor(email));
  await page.getByRole("button", { name: "Me connecter" }).click();
  return email;
}

/** Termine le parcours d'inscription par l'API (pour les tests qui portent sur autre chose), puis recharge. */
export async function finishOnboardingViaApi(page: Page, request: APIRequestContext): Promise<void> {
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const headers = { authorization: `Bearer ${token}` };
  await request.put(`${API}/company/identity`, {
    headers,
    data: { siret: null, legalName: "Menuiserie Paul", addressLine1: "1 rue du Bois", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" },
  });
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "COMMANDE" } });
  await request.post(`${API}/onboarding/taxes/later`, { headers, data: {} });
  await request.put(`${API}/company/accountant`, { headers, data: { hasAccountant: false } });
  await request.post(`${API}/onboarding/memory/later`, { headers, data: {} });
  await request.post(`${API}/onboarding/signature/later`, { headers, data: {} });
  await page.reload();
}

/** Mène le parcours par l'API jusqu'à l'étape « Votre façon de travailler », puis recharge. */
export async function reachMemoryStepViaApi(page: Page, request: APIRequestContext): Promise<void> {
  await page.getByRole("heading", { name: "Votre entreprise" }).waitFor(); // session enregistrée
  const token = await page.evaluate(() => window.localStorage.getItem("timbak.session"));
  const headers = { authorization: `Bearer ${token}` };
  await request.put(`${API}/company/identity`, {
    headers,
    data: { siret: null, legalName: "Carrelage Marie", addressLine1: "1 rue du Port", addressLine2: null, postalCode: "97400", city: "Saint-Denis", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" },
  });
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  await request.post(`${API}/onboarding/taxes/later`, { headers, data: {} });
  const last = await request.put(`${API}/company/accountant`, { headers, data: { hasAccountant: false } });
  if (!last.ok()) throw new Error(`parcours par l'API : ${last.status()}`);
  await page.reload();
}

/** PDF minimal portant la réponse simulée du lecteur de documents (assistant simulé de développement, marqueur du faux lecteur). */
export function fakeInvoicePdf(name: string, annotation: object): { name: string; mimeType: string; buffer: Buffer } {
  return { name, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.4\nTIMBAK-FAKE-ANNOTATION:${JSON.stringify(annotation)}\n%%EOF\n`, "utf8") };
}

/** Trace une signature à la souris (ou au doigt simulé) dans la zone de signature. */
export async function drawSignature(page: Page): Promise<void> {
  const box = await page.getByRole("img", { name: "Zone de signature" }).boundingBox();
  if (!box) throw new Error("zone de signature absente");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.15, y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(box.x + box.width * (0.15 + i * 0.035), y + Math.sin(i / 2) * box.height * 0.25);
  await page.mouse.up();
}

/** PNG fabriqué par le navigateur : fond blanc, avec ou sans trait noir (photo de signature simulée). */
export async function photoPng(page: Page, withInk: boolean): Promise<Buffer> {
  const b64 = await page.evaluate((ink) => {
    const c = document.createElement("canvas");
    c.width = 800;
    c.height = 400;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#f4f4f0";
    ctx.fillRect(0, 0, 800, 400);
    if (ink) {
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(150, 250);
      ctx.bezierCurveTo(250, 80, 400, 320, 650, 150);
      ctx.stroke();
    }
    return c.toDataURL("image/png").split(",")[1]!;
  }, withInk);
  return Buffer.from(b64, "base64");
}

/** Ajoute une action « email » à valider pour ce dirigeant (script de développement, écrit directement en base). */
export function seedAction(adminEmail: string, text?: string): string {
  const args = ["--filter", "@timbak/api", "--silent", "dev:action", "--", "--email", adminEmail, ...(text ? ["--text", text] : [])];
  const out = execFileSync("pnpm", args, { encoding: "utf8", env: { ...process.env, DATABASE_URL: process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak" } });
  return (JSON.parse(out.trim().split("\n").at(-1)!) as { id: string }).id;
}

/** Emails d'actions validées écrits par l'API de développement dans la boîte d'envoi. */
export async function sentEmails(): Promise<{ to: string; subject: string; text: string }[]> {
  const content = await readFile(OUTBOX, "utf8").catch(() => "");
  return content
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { kind?: string; to: string; subject: string; text: string })
    .filter((m) => m.kind === "email");
}

/** Ajoute une consommation de l'assistant (en centimes) à l'entreprise de ce dirigeant (script de développement). */
export function seedAiSpend(adminEmail: string, centimes: number): void {
  const args = ["--filter", "@timbak/api", "--silent", "dev:ia", "--", "--email", adminEmail, "--spend", String(centimes)];
  execFileSync("pnpm", args, { encoding: "utf8", env: { ...process.env, DATABASE_URL: process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak" } });
}

/** Réserve une quantité d'un article (comme le fera un devis signé en T2.2), par la base de développement. */
export function seedReservation(adminEmail: string, itemLabel: string, qtyMilli: number): void {
  const url = process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak";
  const e = adminEmail.replace(/'/g, "''");
  const l = itemLabel.replace(/'/g, "''");
  const script = `BEGIN;
SELECT set_config('app.org_id', (SELECT organization_id::text FROM users WHERE email = '${e}'), true);
INSERT INTO stock_movements (organization_id, item_id, kind, physical_delta_milli, reserved_delta_milli)
  SELECT organization_id, id, 'RESERVATION', 0, ${Math.trunc(qtyMilli)} FROM catalog_items
  WHERE label = '${l}' AND organization_id = (SELECT organization_id FROM users WHERE email = '${e}');
COMMIT;`;
  execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-q", "-c", script], { encoding: "utf8" });
}

/**
 * Crée un compte dirigeant et ouvre sa session par l'API, depuis une adresse réseau fictive à lui (en-tête du proxy) :
 * la suite complète reste sous le plafond d'essais de connexion par adresse, qui n'est pas affaibli pour les tests.
 */
export async function signupViaApi(page: Page, request: APIRequestContext, name: string): Promise<string> {
  const email = uniqueEmail(name.toLowerCase());
  const headers = { "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` };
  const signup = await request.post(`${API}/auth/signup`, { headers, data: { organizationName: `Entreprise de ${name}`, displayName: name, email } });
  if (!signup.ok()) throw new Error(`inscription par l'API : ${signup.status()}`);
  const verify = await request.post(`${API}/auth/login/verify`, { headers, data: { email, code: await lastCodeFor(email) } });
  if (!verify.ok()) throw new Error(`connexion par l'API : ${verify.status()}`);
  const { token } = (await verify.json()) as { token: string };
  await ownAddress(page);
  await page.goto("/");
  await page.evaluate((t) => window.localStorage.setItem("timbak.session", t), token);
  await page.reload();
  return email;
}

/**
 * Devis signé prêt à envoyer, entièrement par l'API (T2.2 étape 2) : taux confirmés, signature enregistrée,
 * client (avec ou sans email), une ligne de catalogue à 189 € HT, signature du devis comme l'aperçu.
 */
export async function signedQuoteViaApi(page: Page, request: APIRequestContext, o: { clientEmail: string | null }): Promise<{ id: string; number: string }> {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "VENTE", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2025-03-01", chargesVat: "YES", declarationPeriod: "TRIMESTRIELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  if (!(await request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } })).ok()) throw new Error("taux non confirmés");
  const png = (await photoPng(page, true)).toString("base64");
  const sig = await request.put(`${API}/company/signature`, { headers, data: { imagePngBase64: png, source: "PHOTO" } });
  if (!sig.ok()) throw new Error(`signature : ${sig.status()}`);
  const client = await (await request.post(`${API}/clients`, { headers, data: { name: "Mme Payet", email: o.clientEmail, phone: null, addressLine1: "12 chemin des Hauts", addressLine2: null, postalCode: "69002", city: "Lyon" } })).json();
  const item = await (await request.post(`${API}/catalog`, { headers, data: { kind: "PRESTATION", label: "Pose de radiateur", reference: null, unit: "HEURE", unitPriceCents: 18_900, vatCategory: "NORMAL", purchasePriceCents: null } })).json();
  const draft = await (
    await request.post(`${API}/quotes`, {
      headers,
      data: { clientId: client.id, site: null, note: null, validityDays: 30, depositBp: null, lines: [{ catalogItemId: item.id, label: "Pose de radiateur", unit: "HEURE", qtyMilli: 1000, unitPriceCents: 18_900, vatCategory: "NORMAL" }] },
    })
  ).json();
  const signed = await request.post(`${API}/quotes/${draft.id}/sign`, { headers, data: { updatedAt: draft.updatedAt, totalTtcCents: draft.totalTtcCents } });
  if (!signed.ok()) throw new Error(`signature du devis : ${signed.status()} ${await signed.text()}`);
  return { id: draft.id as string, number: (await signed.json()).number as string };
}

/** Envois de devis écrits dans la boîte d'envoi de développement : pièces jointes par nom et empreinte, jamais le contenu. */
export async function sentQuoteEmails(): Promise<{ to: string; subject: string; attachments?: { name: string; sha256: string }[] }[]> {
  const content = await readFile(OUTBOX, "utf8").catch(() => "");
  return content
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { kind?: string; to: string; subject: string; attachments?: { name: string; sha256: string }[] })
    .filter((m) => m.kind === "email" && m.attachments);
}

/**
 * Relevé PDF d'une page, valide (le serveur compte ses pages avant lecture), portant la réponse simulée du lecteur de
 * documents dans un commentaire (marqueur du faux lecteur de l'assistant simulé).
 */
export function fakeStatementPdf(name: string, annotation: object): { name: string; mimeType: string; buffer: Buffer } {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>"];
  let out = `%PDF-1.4\n%TIMBAK-FAKE-ANNOTATION:${JSON.stringify(annotation)}\n`;
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name, mimeType: "application/pdf", buffer: Buffer.from(out, "utf8") };
}

/** SIRET au hasard dont la clé est juste : un SIREN ne s'active qu'une fois dans tout Timbak. */
export function randomSiret(): string {
  for (;;) {
    const siren = String(100_000_000 + Math.floor(Math.random() * 799_999_999));
    for (let n = 0; n < 100; n++) {
      const s = siren + String(n).padStart(5, "0");
      const sum = [...s].reverse().reduce((acc, c, i) => {
        let d = Number(c) * (i % 2 ? 2 : 1);
        if (d > 9) d -= 9;
        return acc + d;
      }, 0);
      if (sum % 10 === 0) return s;
    }
  }
}

/** Clients de démonstration de la plateforme simulée (T2.4 étape 3b) : voir DEMO_CLIENTS côté API. */
export const DEMO_CLIENT_SIRENS = { inscrit: "404833048", offline: "900000001", outside: "910000009", refuses: "920000007" } as const;

/**
 * Micro-entrepreneur prêt à facturer et branché à la plateforme simulée, entièrement par l'API (T2.4 étape 3b) :
 * SIRET, taux en franchise confirmés, signature, réglages des factures, activation ; un client pro par SIREN demandé
 * et un brouillon de facture (2 h de pose à 45 €) pour chacun.
 */
export async function readyToSendViaApi(page: Page, request: APIRequestContext, sirens: readonly string[]): Promise<{ drafts: { id: string; updatedAt: string; totalTtcCents: number }[]; headers: Record<string, string> }> {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const ok = async (what: string, r: Promise<{ ok(): boolean; status(): number }>) => {
    const res = await r;
    if (!res.ok()) throw new Error(`${what} : ${res.status()}`);
  };
  await ok("identité", request.put(`${API}/company/identity`, { headers, data: { siret: randomSiret(), legalName: "Plomberie du Lagon", addressLine1: "12 rue des Lilas", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" } }));
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "SERVICES_BIC", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2020-01-01", chargesVat: "NO", declarationPeriod: "MENSUELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  await ok("taux", request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } }));
  const png = (await photoPng(page, true)).toString("base64");
  await ok("signature", request.put(`${API}/company/signature`, { headers, data: { imagePngBase64: png, source: "PHOTO" } }));
  await ok("réglages", request.put(`${API}/invoice-settings`, { headers, data: { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: null, vatNumberConfirmed: false, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false } }));
  const activation = await (await request.post(`${API}/einvoice/activation`, { headers, data: {} })).json();
  await ok("retour d'inscription", request.get(new URL(activation.url as string, API).toString()));
  const drafts = [];
  for (const siren of sirens) {
    const client = await (await request.post(`${API}/clients`, { headers, data: { name: `Garage ${siren.slice(0, 3)}`, email: `garage-${siren}@exemple.fr`, phone: null, addressLine1: "3 rue du Port", addressLine2: null, postalCode: "97420", city: "Le Port", kind: "PROFESSIONNEL", siren } })).json();
    const today = new Date().toISOString().slice(0, 10);
    const d = await (
      await request.post(`${API}/invoices`, {
        headers,
        data: { clientId: client.id, site: null, operationDate: today, purchaseOrder: null, paymentDays: 30, note: null, lines: [{ catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 2_000, unitPriceCents: 4_500, vatCategory: "NORMAL", nature: "SERVICE" }] },
      })
    ).json();
    if (d.issueBlockers?.length) throw new Error(`brouillon bloqué : ${d.issueBlockers.join(", ")}`);
    drafts.push(d as { id: string; updatedAt: string; totalTtcCents: number });
  }
  await page.reload();
  return { drafts, headers };
}

/**
 * Factures émises et envoyées au client par email, entièrement par l'API (T2.5) : SIRET, taux confirmés, signature,
 * réglages des factures, un client par entrée (2 h de pose à 45 €), émission, envoi validé puis parti (5 s).
 */
export async function sentInvoicesViaApi(page: Page, request: APIRequestContext, clients: readonly { name: string; email: string }[]): Promise<{ invoices: { id: string; number: string; clientId: string }[]; headers: Record<string, string> }> {
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  const ok = async <T>(what: string, r: Promise<{ ok(): boolean; status(): number; json(): Promise<T> }>): Promise<T> => {
    const res = await r;
    if (!res.ok()) throw new Error(`${what} : ${res.status()}`);
    return res.json().catch(() => undefined as T);
  };
  await ok("identité", request.put(`${API}/company/identity`, { headers, data: { siret: randomSiret(), legalName: "Plomberie du Lagon", addressLine1: "12 rue des Lilas", addressLine2: null, postalCode: "69001", city: "Lyon", legalFormCode: "1000", nafCode: null, nafNomenclature: null, source: "MANUAL" } }));
  const answers = { territory: "FR_METRO", isMicro: true, microActivity: "SERVICES_BIC", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2020-01-01", chargesVat: "NO", declarationPeriod: "MENSUELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  await ok("taux", request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } }));
  const png = (await photoPng(page, true)).toString("base64");
  await ok("signature", request.put(`${API}/company/signature`, { headers, data: { imagePngBase64: png, source: "PHOTO" } }));
  await ok("réglages", request.put(`${API}/invoice-settings`, { headers, data: { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: null, vatNumberConfirmed: false, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false } }));
  const invoices = [];
  for (const c of clients) {
    const client = await ok<{ id: string }>("client", request.post(`${API}/clients`, { headers, data: { name: c.name, email: c.email, phone: null, addressLine1: "3 rue du Port", addressLine2: null, postalCode: "69002", city: "Lyon", kind: "PROFESSIONNEL", siren: null } }));
    const today = new Date().toISOString().slice(0, 10);
    const d = await ok<{ id: string; updatedAt: string; totalTtcCents: number }>("brouillon", request.post(`${API}/invoices`, { headers, data: { clientId: client.id, site: null, operationDate: today, purchaseOrder: null, paymentDays: 30, note: null, lines: [{ catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 2_000, unitPriceCents: 4_500, vatCategory: "NORMAL", nature: "SERVICE" }] } }));
    const issued = await ok<{ number: string }>("émission", request.post(`${API}/invoices/${d.id}/issue`, { headers, data: { updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents } }));
    const sent = await ok<{ actionId: string; payloadSha256: string }>("envoi", request.post(`${API}/invoices/${d.id}/email`, { headers, data: { to: c.email, subject: `Facture ${issued.number}`, text: "Bonjour,\n\nVous trouverez la facture ci-jointe.", saveEmailOnClient: false } }));
    await ok("validation", request.post(`${API}/actions/${sent.actionId}/approve`, { headers, data: { payloadSha256: sent.payloadSha256 } }));
    invoices.push({ id: d.id, number: issued.number, clientId: client.id });
  }
  // Les envois partent 5 s après la validation : on attend qu'ils soient tous partis.
  for (const i of invoices)
    for (let n = 0; ; n++) {
      const detail = (await (await request.get(`${API}/invoices/${i.id}`, { headers })).json()) as { lastEmail: unknown };
      if (detail.lastEmail) break;
      if (n > 60) throw new Error(`facture ${i.number} pas partie`);
      await new Promise((r) => setTimeout(r, 500));
    }
  return { invoices, headers };
}

/** Recule l'échéance de ces factures de `lateDays` jours puis lance le passage des relances (script de développement). */
export function reminderPassAfter(adminEmail: string, numbers: readonly string[], lateDays: number): { prepared: number } {
  const args = ["--filter", "@timbak/api", "--silent", "dev:relances", "--", "--email", adminEmail, "--late-days", String(lateDays), ...numbers.flatMap((n) => ["--invoice", n])];
  const out = execFileSync("pnpm", args, { encoding: "utf8", env: { ...process.env, TIMBAK_DEV_SCRIPTS: "1", DATABASE_URL: process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak" } });
  return JSON.parse(out.trim().split("\n").at(-1)!) as { prepared: number };
}

/** Recule le premier envoi du lien des dossiers ouverts puis lance le passage des relances de dossiers (base locale, T3.3). */
export function folderReminderPassAfter(adminEmail: string, days: number): { prepared: number } {
  const args = ["--filter", "@timbak/api", "--silent", "dev:relances-dossiers", "--", "--email", adminEmail, "--days", String(days)];
  const out = execFileSync("pnpm", args, { encoding: "utf8", env: { ...process.env, TIMBAK_DEV_SCRIPTS: "1", DATABASE_URL: process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak" } });
  return JSON.parse(out.trim().split("\n").at(-1)!) as { prepared: number };
}

/** PDF d'essai écrit à la main (aucune bibliothèque dans l'application) : pages A4, la 2e tournée de 90° si demandé. */
/** PDF écrit à la main ; `note` ajoute sur la page une annotation (carré rouge dessiné, 300..400 × 400..500 pt) comme en ajoutent les outils « remplir et signer ». */
export function testPdf(pages: { text: string; rotate?: number; note?: boolean }[]): Buffer {
  const objs: string[] = [];
  const kids: string[] = [];
  const font = 3 + pages.length * 2;
  pages.forEach((p, i) => {
    const page = 3 + i * 2;
    const content = page + 1;
    kids.push(`${page} 0 R`);
    const stream = `BT /F1 24 Tf 72 760 Td (${p.text}) Tj ET\nBT /F1 12 Tf 72 120 Td (Signature :) Tj ET`;
    const annot = p.note ? ` /Annots [${font + 1} 0 R]` : "";
    objs[page] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]${p.rotate ? ` /Rotate ${p.rotate}` : ""}${annot} /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`;
    objs[content] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
  });
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`;
  objs[font] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  if (pages.some((p) => p.note)) {
    const ap = "1 0 0 rg 0 0 100 100 re f";
    objs[font + 1] = `<< /Type /Annot /Subtype /Square /Rect [300 400 400 500] /F 4 /AP << /N ${font + 2} 0 R >> >>`;
    objs[font + 2] = `<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] /Length ${ap.length} >>\nstream\n${ap}\nendstream`;
  }
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let n = 1; n < objs.length; n++) {
    offsets[n] = Buffer.byteLength(out, "latin1");
    out += `${n} 0 obj\n${objs[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objs.length; n++) out += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** Nouvelle demande déjà lue (T4.2) : écrite directement en base de développement, sans passer par la lecture. */
export function seedRequest(adminEmail: string, contactName: string): void {
  const url = process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak";
  const e = adminEmail.replace(/'/g, "''");
  const n = contactName.replace(/'/g, "''");
  const script = `INSERT INTO client_requests (organization_id, source, contact_name, wanted, wished_from, wished_to, status, reading_state)
  SELECT organization_id, 'COLLE', '${n}', 'Pose de parquet', current_date, current_date + 30, 'NOUVELLE', 'LUE' FROM users WHERE email = '${e}';`;
  execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-q", "-c", script], { encoding: "utf8" });
}

/** Avis de conservation ouvert (T4.3 1b) : une commande close il y a 3 ans, ses photos et son vocal, effacés dans 30 jours. */
export function seedConservationNotice(adminEmail: string, missionTitle: string): void {
  const url = process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak";
  const e = adminEmail.replace(/'/g, "''");
  const t = missionTitle.replace(/'/g, "''");
  const script = `DO $$
DECLARE o uuid; u uuid; m uuid;
BEGIN
  SELECT organization_id, id INTO o, u FROM users WHERE email = '${e}';
  INSERT INTO missions (organization_id, title, status, started_at, created_by) VALUES (o, '${t}', 'COMMENCEE', now() - interval '3 years 1 month', u) RETURNING id INTO m;
  INSERT INTO field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, duration_ms, sha256, captured_at, received_at)
    SELECT gen_random_uuid(), o, m, u, k::field_report_kind, CASE WHEN k = 'PHOTO' THEN 'image/jpeg' ELSE 'audio/webm' END, 1000, CASE WHEN k = 'VOCAL' THEN 3000 END, decode(repeat('01', 32), 'hex'), now() - interval '3 years 1 month', now() - interval '3 years 1 month'
    FROM unnest(ARRAY['PHOTO', 'PHOTO', 'PHOTO', 'VOCAL']) AS k;
  UPDATE missions SET status = 'TERMINEE', closed_at = now() - interval '3 years' + interval '10 days' WHERE id = m;
  INSERT INTO conservation_notices (organization_id, created_on, purge_on, items) VALUES (o, current_date, current_date + 30, jsonb_build_array(
    jsonb_build_object('kind', 'PHOTOS', 'id', m, 'count', 3, 'dueOn', (current_date + 10)::text),
    jsonb_build_object('kind', 'VOCAUX', 'id', m, 'count', 1, 'dueOn', (current_date + 10)::text)));
END $$;`;
  execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-q", "-c", script], { encoding: "utf8" });
}

/**
 * Contraste du texte visible (T4.4, ADR-050) : couleur du texte (opacités des parents comprises) contre le fond réel
 * (fonds translucides mêlés jusqu'au premier fond opaque). Ignore les commandes désactivées. Renvoie « texte (ratio) »
 * pour chaque texte sous `min`.
 */
export async function checkContrast(page: Page, min = 4.5, scope = "body"): Promise<string[]> {
  return page.evaluate(
    ({ min, scope }) => {
      type C = [number, number, number, number];
      const parse = (s: string): C => {
        const n = (s.match(/[\d.]+/g) ?? []).map(Number);
        return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? 1];
      };
      const over = (top: C, under: C): C => [0, 1, 2].map((i) => top[i]! * top[3] + under[i]! * (1 - top[3])).concat(1) as C;
      const lum = (c: C) => {
        const [r, g, b] = c.slice(0, 3).map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const root = document.querySelector(scope) ?? document.body;
      const out: string[] = [];
      for (const el of root.querySelectorAll("*")) {
        if (!(el instanceof HTMLElement)) continue;
        if (![...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "")) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === "hidden") continue;
        if (el.closest("[disabled],[aria-disabled='true'],[aria-hidden='true']")) continue;
        let opacity = 1;
        const layers: C[] = [];
        let base: C | null = null;
        for (let e: Element | null = el; e; e = e.parentElement) {
          const st = getComputedStyle(e);
          opacity *= Number(st.opacity);
          const bg = parse(st.backgroundColor);
          if (st.backgroundColor === "transparent" || bg[3] === 0) continue;
          if (bg[3] >= 1) {
            base = bg;
            break;
          }
          layers.push(bg);
        }
        let bg: C = base ?? parse(getComputedStyle(document.documentElement).backgroundColor);
        if (bg[3] < 1) bg = [255, 255, 255, 1];
        for (const l of layers.reverse()) bg = over(l, bg);
        const fg = parse(getComputedStyle(el).color);
        const text = over([fg[0], fg[1], fg[2], fg[3] * opacity], bg);
        const [a, b] = [lum(text), lum(bg)].sort((x, y) => y - x) as [number, number];
        const ratio = (a + 0.05) / (b + 0.05);
        if (ratio < min) out.push(`${(el.textContent ?? "").trim().slice(0, 40)} (${ratio.toFixed(2)})`);
      }
      return out;
    },
    { min, scope },
  );
}

/** Retour à l'accueil par la barre latérale : sur ordinateur large, l'écran n'a plus son bouton « Retour à l'accueil ». */
export async function goHome(page: Page): Promise<void> {
  await page.getByRole("navigation", { name: "Navigation principale" }).getByRole("button", { name: "Accueil", exact: true }).click();
}
