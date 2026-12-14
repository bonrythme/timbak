import { loginCodeText, textToHtml, type EmailSender } from "./email.js";

/**
 * Seul point d'entrée vers Brevo (CLAUDE.md §8, ADR-015).
 * API « send a transactional email » : POST https://api.brevo.com/v3/smtp/email, en-tête `api-key`,
 * réponse 201 en cas de succès, 400 si la demande est refusée (documentation officielle consultée le 2026-12-13 ;
 * champs `sender`, `to[].name`, `replyTo`, `textContent`, `htmlContent` revérifiés le 2026-12-13 sur le SDK officiel getbrevo/brevo-node).
 * Pièces jointes (revérifié le 2026-12-14, developers.brevo.com/reference/send-transac-email) : `attachment` =
 * liste de `{ content (base64), name }`, `pdf` autorisé ; 20 Mo au plus par email, pièces jointes comprises.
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
    async sendEmail(msg) {
      try {
        const res = await fetchFn(BREVO_URL, {
          method: "POST",
          headers: { "api-key": o.apiKey, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            sender: { email: o.from, name: msg.fromName ?? "Timbak" },
            to: [msg.toName ? { email: msg.to, name: msg.toName } : { email: msg.to }],
            ...(msg.replyTo ? { replyTo: { email: msg.replyTo } } : {}),
            subject: msg.subject,
            textContent: msg.text,
            htmlContent: textToHtml(msg.text),
            ...(msg.attachments?.length ? { attachment: msg.attachments.map((a) => ({ name: a.name, content: Buffer.from(a.content).toString("base64") })) } : {}),
          }),
        });
        // Le corps de la réponse n'est jamais lu ni repris (il pourrait contenir la clé ou le contenu).
        if (res.status === 201) return { ok: true };
        if (res.status === 400) return { ok: false, outcome: "REFUSE" };
        // Autre refus explicite (clé, compte…) : rien n'est parti. Erreur du service (5xx) : le message a pu partir.
        return { ok: false, outcome: res.status >= 400 && res.status < 500 ? "ERREUR" : "INCERTAIN" };
      } catch {
        // Panne réseau ou délai dépassé : la demande a pu arriver chez Brevo, l'envoi n'est pas confirmé.
        return { ok: false, outcome: "INCERTAIN" };
      }
    },
  };
}
