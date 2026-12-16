import { z } from "zod";
import { WISHED_KINDS } from "./wished.js";

/* Échanges des demandes entrantes (T4.1 étape 2, ADR-045). Tout ce qui vient du formulaire public ou d'un email est
 * une donnée venue de l'extérieur : bornée, nettoyée, jamais interprétée comme une consigne. */
export const REQUEST_LIMITS = Object.freeze({
  formItems: 30,
  qtyChars: 12,
  nameChars: 120,
  emailChars: 254,
  phoneChars: 30,
  addressChars: 300,
  otherChars: 500,
  detailsChars: 2_000,
  pasteChars: 20_000,
  readingLines: 30,
  labelChars: 200,
  questionChars: 200,
  /** Corps d'un envoi du formulaire public, en octets. */
  formBytes: 16_384,
});

// eslint-disable-next-line no-control-regex
const ONE_LINE_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// eslint-disable-next-line no-control-regex
const MULTI_LINE_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
const line = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !ONE_LINE_CONTROL.test(v), "caractère interdit");
const block = (max: number) =>
  z
    .string()
    .transform((v) => v.replace(/\r\n?/g, "\n").trim())
    .pipe(z.string().max(max).refine((v) => !MULTI_LINE_CONTROL.test(v), "caractère interdit"));
const optionalLine = (max: number) =>
  line(0, max)
    .optional()
    .transform((v) => (v ? v : undefined));

/** Formulaire du lien de demande (page publique). Un téléphone ou un email au moins. */
export const requestFormSchema = z
  .object({
    name: line(1, REQUEST_LIMITS.nameChars),
    phone: optionalLine(REQUEST_LIMITS.phoneChars),
    email: z
      .string()
      .trim()
      .max(REQUEST_LIMITS.emailChars)
      .optional()
      .transform((v) => (v ? v.toLowerCase() : undefined))
      .pipe(z.email().optional()),
    address: optionalLine(REQUEST_LIMITS.addressChars),
    items: z
      .array(z.object({ itemId: z.uuid(), qty: line(1, REQUEST_LIMITS.qtyChars) }).strict())
      .max(REQUEST_LIMITS.formItems)
      .default([]),
    other: block(REQUEST_LIMITS.otherChars).optional(),
    details: block(REQUEST_LIMITS.detailsChars).optional(),
    when: z.enum(WISHED_KINDS),
    date: z.iso.date().optional(),
    /** Champ piège invisible : rempli = robot (écarté sans le dire). */
    trap: z.string().max(200).default(""),
    /** Heure d'ouverture du formulaire, signée par le serveur. */
    issuedAt: z.string().max(300),
  })
  .strict()
  .refine((f) => Boolean(f.phone || f.email), { message: "téléphone ou email", path: ["phone"] });
export type RequestForm = z.infer<typeof requestFormSchema>;

/** Forme gardée en base (`client_requests.form`) : seulement les articles cochés et « Autre chose ». */
export const storedRequestFormSchema = z
  .object({
    items: z.array(z.object({ itemId: z.uuid(), qty: z.string().max(REQUEST_LIMITS.qtyChars) }).strict()).max(REQUEST_LIMITS.formItems),
    other: z.string().max(REQUEST_LIMITS.otherChars).nullable(),
  })
  .strict();
export type StoredRequestForm = z.infer<typeof storedRequestFormSchema>;

/** Ce que voit la page publique : raison sociale, libellés et unités cochés (jamais un prix), heure signée. */
export const requestFormViewSchema = z
  .object({
    companyName: z.string(),
    items: z.array(z.object({ id: z.uuid(), label: z.string(), unit: z.string() }).strict()),
    issuedAt: z.string(),
    /** Ligne d'information sous le formulaire, écrite par le serveur. */
    info: z.string(),
  })
  .strict();
export type RequestFormView = z.infer<typeof requestFormViewSchema>;

/** Réponse imposée à l'assistant (tâche `demande_lecture`) : aucun prix, quantité en texte ou `null` si non dite. */
export const requestReadingSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            itemId: z.uuid().nullable(),
            label: z.string().trim().min(1).max(REQUEST_LIMITS.labelChars),
            qty: z.string().trim().max(REQUEST_LIMITS.qtyChars).nullable(),
          })
          .strict(),
      )
      .max(REQUEST_LIMITS.readingLines),
    wished: z.object({ kind: z.enum(WISHED_KINDS), date: z.iso.date().nullable() }).strict().nullable(),
    clear: z.boolean(),
    question: z.string().trim().max(400).nullable(),
    contact: z
      .object({
        name: z.string().trim().max(REQUEST_LIMITS.nameChars).nullable(),
        email: z.string().trim().max(REQUEST_LIMITS.emailChars).nullable(),
        phone: z.string().trim().max(REQUEST_LIMITS.phoneChars).nullable(),
        address: z.string().trim().max(REQUEST_LIMITS.addressChars).nullable(),
      })
      .strict(),
  })
  .strict();
export type RequestReading = z.infer<typeof requestReadingSchema>;

/** « Coller un email » (dirigeant). */
export const pasteRequestSchema = z.object({ text: block(REQUEST_LIMITS.pasteChars).pipe(z.string().min(1)) }).strict();

/** Créneau en heure locale du territoire (« 2026-12-17 », « 09:00 », « 10:00 »). */
export const localSlotSchema = z.object({ date: z.iso.date(), debut: z.string(), fin: z.string() }).strict();
export type LocalSlot = z.infer<typeof localSlotSchema>;

/** Détail de la couleur, calculé par le code et gardé avec la demande (montré tel quel au dirigeant). */
export const lightDetailSchema = z
  .object({
    reason: z.enum(["STOCK", "PLANNING", "HORAIRES", "PAS_CLAIR", "VIDE", "NON_RELIE", "QUANTITE"]).nullable(),
    lines: z.array(z.object({ itemId: z.uuid().nullable(), label: z.string(), qtyMilli: z.number().int().nullable(), unit: z.string().nullable() }).strict()),
    missing: z.array(z.string()),
    restockKnown: z.boolean(),
    slot: localSlotSchema.nullable(),
    /** Agenda non relu depuis plus de 2 h : à signaler à côté du créneau. */
    staleAgenda: z.object({ label: z.string(), since: z.string() }).strict().nullable(),
    question: z.string().nullable(),
  })
  .strict();
export type LightDetail = z.infer<typeof lightDetailSchema>;
