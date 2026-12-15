/** Repère remplacé par l'adresse du lien à l'envoi et à l'écran du dirigeant : l'adresse n'est jamais écrite en base. */
export const LINK_MARK = "[lien du dossier]";
const SUBJECT_MAX = 200;

/**
 * Email au client avec le lien de dépôt (T3.3 étape 2, ADR-042) : modèle fixe, sans assistant, tutoiement ou
 * vouvoiement lu dans la Mémoire d'entreprise. `LIEN` liste les pièces demandées ; `RELANCE` seulement les pièces
 * à déposer ou à refaire (avec le motif).
 */
export function depotEmailText(i: {
  variant: "LIEN" | "RELANCE";
  companyName: string;
  senderName: string | null;
  folderTitle: string;
  pieces: readonly { label: string; reason: string | null }[];
  address: "VOUS" | "TU";
}): { subject: string; text: string } {
  const tu = i.address === "TU";
  const list = i.pieces.map((p) => `- ${p.label}${p.reason ? ` (à refaire : ${p.reason})` : ""}`).join("\n");
  const intro =
    i.variant === "LIEN"
      ? tu
        ? `Pour ton dossier « ${i.folderTitle} », peux-tu déposer ces pièces en ligne ? Une photo prise avec ton téléphone suffit, pas besoin de compte.`
        : `Pour votre dossier « ${i.folderTitle} », pouvez-vous déposer ces pièces en ligne ? Une photo prise avec votre téléphone suffit, pas besoin de compte.`
      : tu
        ? `Petit rappel pour ton dossier « ${i.folderTitle} » : il manque encore ces pièces.`
        : `Petit rappel pour votre dossier « ${i.folderTitle} » : il manque encore ces pièces.`;
  const linkLine = tu ? `Pour les déposer : ${LINK_MARK}` : `Pour les déposer : ${LINK_MARK}`;
  const signature = i.senderName ? `${i.senderName} — ${i.companyName}` : i.companyName;
  const head = i.variant === "LIEN" ? "Pièces à déposer — " : "Rappel — pièces à déposer — ";
  const raw = `${head}${i.folderTitle}`;
  const subject = raw.length <= SUBJECT_MAX ? raw : `${[...raw].slice(0, SUBJECT_MAX - 1).join("").trimEnd()}…`;
  return { subject, text: `Bonjour,\n\n${intro}\n\n${list}\n\n${linkLine}\n\nMerci,\n${signature}` };
}
