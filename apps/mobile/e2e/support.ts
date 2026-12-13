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
export async function signupAndLogin(page: Page, name: string, email = uniqueEmail(name.toLowerCase())): Promise<string> {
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
  await page.reload();
}
