/** Ce que le reste de l'API sait de l'envoi d'emails. Le fournisseur reste caché derrière. */
export interface EmailSender {
  sendLoginCode(to: string, code: string): Promise<void>;
}

export function loginCodeText(code: string): string {
  return `Votre code de connexion Timbak : ${code}. Il est valable 10 minutes. Si vous n'avez rien demandé, ignorez ce message.`;
}

/** Développement uniquement : écrit le code dans le terminal de l'API au lieu de l'envoyer. */
export function createConsoleSender(log: (line: string) => void): EmailSender {
  return {
    async sendLoginCode(to, code) {
      log(`[email simulé] à ${to} : code ${code}`);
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
