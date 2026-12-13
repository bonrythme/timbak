import { loginCodeText, type EmailSender } from "./email.js";

/**
 * Seul point d'entrée vers Brevo (CLAUDE.md §8, ADR-015).
 * API « send a transactional email » : POST https://api.brevo.com/v3/smtp/email, en-tête `api-key`,
 * réponse 201 en cas de succès (documentation officielle consultée le 2026-12-13).
 */
const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

export function createBrevoSender(o: { apiKey: string; from: string; fetchFn?: typeof fetch }): EmailSender {
  const fetchFn = o.fetchFn ?? fetch;
  return {
    async sendLoginCode(to, code) {
      const text = loginCodeText(code);
      const res = await fetchFn(BREVO_URL, {
        method: "POST",
        headers: { "api-key": o.apiKey, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          sender: { email: o.from, name: "Timbak" },
          to: [{ email: to }],
          subject: "Votre code Timbak",
          textContent: text,
          htmlContent: `<p style="font-size:16px">${text}</p>`,
        }),
      });
      if (res.status !== 201) {
        // Le corps de la réponse n'est pas repris : il pourrait contenir la clé ou le contenu.
        throw new Error(`Envoi d'email refusé par le fournisseur (statut ${res.status}).`);
      }
    },
  };
}
