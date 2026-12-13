import { appendFile } from "node:fs/promises";

/** Ce que le reste de l'API sait de l'envoi d'emails. Le fournisseur reste caché derrière. */
export interface EmailSender {
  sendLoginCode(to: string, code: string): Promise<void>;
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
  };
}

/** Tests : garde les envois en mémoire. */
export function createFakeSender(): EmailSender & { sent: { to: string; code: string }[] } {
  const sent: { to: string; code: string }[] = [];
  return {
    sent,
    async sendLoginCode(to, code) {
      sent.push({ to, code });
    },
  };
}
