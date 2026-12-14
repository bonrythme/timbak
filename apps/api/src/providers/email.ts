import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";

/** Ce que le reste de l'API sait de l'envoi d'emails. Le fournisseur reste caché derrière. */
export interface EmailSender {
  sendLoginCode(to: string, code: string): Promise<void>;
  /** Email d'une action validée (T1.2). Ne lève jamais : renvoie un code simple en cas d'échec. */
  sendEmail(msg: OutgoingEmail): Promise<SendResult>;
}

export interface OutgoingEmail {
  to: string;
  toName?: string | undefined;
  subject: string;
  /** Texte brut, envoyé tel quel (et en HTML échappé). */
  text: string;
  /** Nom affiché de l'expéditeur (l'entreprise du dirigeant). */
  fromName?: string | undefined;
  /** Les réponses du client arrivent chez le dirigeant. */
  replyTo?: string | undefined;
  /** Pièces jointes (T2.2 étape 2 : le PDF signé d'un devis). */
  attachments?: { name: string; content: Uint8Array }[] | undefined;
}

/**
 * REFUSE : le service a refusé le message (rien n'est parti). ERREUR : l'envoi n'a pas pu se faire (rien n'est parti).
 * INCERTAIN : pas de réponse claire (panne réseau, erreur du service) : le message a pu partir, on ne renvoie jamais.
 */
export type SendResult = { ok: true } | { ok: false; outcome: "REFUSE" | "ERREUR" | "INCERTAIN" };

/** Version HTML d'un texte brut : tout est échappé, les sauts de ligne deviennent des `<br>`. */
export function textToHtml(text: string): string {
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  return `<div style="font-size:16px;font-family:sans-serif">${escaped.replace(/\r?\n/g, "<br>")}</div>`;
}

export function loginCodeText(code: string): string {
  return `Votre code de connexion Timbak : ${code}. Il est valable 10 minutes. Si vous n'avez rien demandé, ignorez ce message.`;
}

/**
 * Développement uniquement (refusé en production par `loadConfig`) : écrit le code dans le terminal de l'API,
 * et, si `outboxFile` est donné, l'ajoute à ce fichier (une ligne JSON) pour les tests de bout en bout.
 */
export function createConsoleSender(log: (line: string) => void, outboxFile?: string): EmailSender {
  return {
    async sendLoginCode(to, code) {
      log(`[email simulé] à ${to} : code ${code}`);
      if (outboxFile) await appendFile(outboxFile, `${JSON.stringify({ to, code })}\n`);
    },
    async sendEmail(msg) {
      // Développement : jamais le texte dans le terminal ; le fichier de boîte d'envoi (tests de bout en bout) le garde.
      log(`[email simulé] à ${msg.to}`);
      // Pièces jointes : seulement le nom et l'empreinte (jamais le contenu).
      const { attachments, ...rest } = msg;
      const files = attachments?.map((a) => ({ name: a.name, sha256: createHash("sha256").update(a.content).digest("hex") }));
      if (outboxFile) await appendFile(outboxFile, `${JSON.stringify({ kind: "email", ...rest, ...(files ? { attachments: files } : {}) })}\n`);
      return { ok: true };
    },
  };
}

/** Tests : garde les envois en mémoire. */
export function createFakeSender(): EmailSender & { sent: { to: string; code: string }[]; sentEmails: OutgoingEmail[] } {
  const sent: { to: string; code: string }[] = [];
  const sentEmails: OutgoingEmail[] = [];
  return {
    sent,
    sentEmails,
    async sendLoginCode(to, code) {
      sent.push({ to, code });
    },
    async sendEmail(msg) {
      sentEmails.push(msg);
      return { ok: true };
    },
  };
}
