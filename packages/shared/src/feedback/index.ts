import { z } from "zod";

/**
 * Retours des pilotes (18/12, demande de Nicolas) : un email envoyé à l'équipe Timbak, rien n'est gardé en base.
 * Le contexte (compte, entreprise) est ajouté par le serveur depuis la session, jamais lu dans le corps de la requête.
 */
export const FEEDBACK_KINDS = ["SOUCI", "AMELIORATION"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_PLATFORMS = ["Windows", "Mac", "Linux", "iOS", "Android", "Web"] as const;
export type FeedbackPlatform = (typeof FEEDBACK_PLATFORMS)[number];
export const FEEDBACK_LIMITS = { minChars: 3, maxChars: 4000, perHour: 5, perDay: 20, orgPerDay: 30 } as const;

/** Une ligne d'information : sans retour à la ligne ni caractère de contrôle, coupée court. */
const shortLine = (max: number) =>
  z
    .string()
    .max(200)
    .transform((s) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max));

export const feedbackInputSchema = z
  .object({
    kind: z.enum(FEEDBACK_KINDS),
    message: z
      .string()
      .max(FEEDBACK_LIMITS.maxChars)
      // Garde les retours à la ligne et tabulations, retire les autres caractères de contrôle.
      .transform((s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim())
      .pipe(z.string().min(FEEDBACK_LIMITS.minChars)),
    screen: shortLine(80),
    appVersion: shortLine(40),
    platform: z.enum(FEEDBACK_PLATFORMS),
  })
  .strict();
export type FeedbackInput = z.infer<typeof feedbackInputSchema>;

export const FEEDBACK_KIND_LABEL: Record<FeedbackKind, string> = {
  SOUCI: "Signaler un souci",
  AMELIORATION: "Proposer une amélioration",
};

export interface FeedbackContext {
  userName: string;
  userEmail: string | null;
  role: "ADMIN" | "FIELD";
  organizationName: string;
  sentAt: Date;
}

/** Objet et texte de l'email de retour (texte brut ; le module d'envoi échappe la version HTML). */
export function feedbackEmail(input: FeedbackInput, ctx: FeedbackContext): { subject: string; text: string } {
  const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, " ").trim();
  const kind = input.kind === "SOUCI" ? "Souci" : "Amélioration";
  const subject = `[Timbak pilote] ${kind} · ${oneLine(ctx.organizationName).slice(0, 80)}`;
  // Contexte d'abord (pris dans la session), message ensuite : le texte libre ne peut pas imiter le bloc d'en haut.
  const text = [
    `Type : ${FEEDBACK_KIND_LABEL[input.kind]}`,
    `Compte : ${oneLine(ctx.userName)}${ctx.userEmail ? ` <${ctx.userEmail}>` : ""} (${ctx.role === "ADMIN" ? "dirigeant" : "salarié"})`,
    `Entreprise : ${oneLine(ctx.organizationName)}`,
    `Écran : ${input.screen || "inconnu"}`,
    `Version : ${input.appVersion || "inconnue"}`,
    `Appareil : ${input.platform}`,
    `Envoyé le : ${ctx.sentAt.toISOString()}`,
    "",
    "Message (écrit par le pilote) :",
    input.message,
  ].join("\n");
  return { subject, text };
}
