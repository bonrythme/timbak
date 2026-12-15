import { z } from "zod";
import { emailSubjectSchema, emailTextSchema } from "../actions/schemas.js";

/*
 * Envoi par email d'un document signé (T3.3 étape 1, ADR-041). Niveau 2 : préparé par le dirigeant, parti seulement
 * après sa validation et 5 s d'annulation, par le moteur d'actions. Texte d'un modèle fixe, sans IA.
 */

// eslint-disable-next-line no-control-regex
const UNSAFE_NAME = /[\u0000-\u001f\u007f-\u009f\u2028\u2029"\\/;:*?<>|]/g;

/** Nom du fichier joint ou téléchargé : ni saut de ligne, ni guillemet, ni barre, ni point-virgule. */
export function documentFileName(title: string, signed: boolean): string {
  const base = title.replace(UNSAFE_NAME, " ").replace(/\s+/g, " ").trim().replace(/\.pdf$/i, "").trim();
  // Coupe par caractère (jamais une moitié d'emoji, qui casserait l'en-tête de téléchargement).
  const cut = [...base].slice(0, 100).join("").trim() || "document";
  return `${cut}${signed ? " - signé" : ""}.pdf`;
}

export function defaultDocumentEmail(d: { title: string; companyName: string; senderName: string | null; signed: boolean }): { subject: string; text: string } {
  const signature = d.senderName ? `${d.senderName} — ${d.companyName}` : d.companyName;
  return {
    subject: `${d.title} — ${d.companyName}`.slice(0, 200),
    text: `Bonjour,\n\nVeuillez trouver ci-joint le document « ${d.title} »${d.signed ? ", signé" : ""}.\n\nCordialement,\n${signature}`,
  };
}

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

/** On envoie ce qu'on a vu : la version (0 = original) et son empreinte affichées à l'écran. */
export const documentEmailRequestSchema = z
  .object({
    seq: z.number().int().min(0),
    expectedSha256: sha256Hex,
    to: z.email().max(254),
    subject: emailSubjectSchema,
    text: emailTextSchema,
    /** Enregistrer l'adresse sur la fiche du client relié. */
    saveEmailOnClient: z.boolean(),
  })
  .strict();
export type DocumentEmailRequest = z.infer<typeof documentEmailRequestSchema>;

export const documentEmailResponseSchema = z.object({ actionId: z.uuid(), payloadSha256: sha256Hex }).strict();
export type DocumentEmailResponse = z.infer<typeof documentEmailResponseSchema>;

/** Ce que l'écran « Envoyer » affiche avant toute modification (dernière version ; l'original seul peut aussi partir). */
export const documentEmailDraftSchema = z
  .object({
    seq: z.number().int().min(0),
    sha256: sha256Hex,
    to: z.string(),
    toName: z.string().nullable(),
    subject: z.string(),
    text: z.string(),
    attachmentName: z.string(),
    byteSize: z.number().int().min(0),
  })
  .strict();
export type DocumentEmailDraft = z.infer<typeof documentEmailDraftSchema>;
