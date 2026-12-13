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
