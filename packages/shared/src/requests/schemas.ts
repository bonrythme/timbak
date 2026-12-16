import { z } from "zod";
import { emailSubjectSchema, emailTextSchema, requestReplySlotSchema } from "../actions/schemas.js";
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
/** `jours` (2 ou plus) : travail de plusieurs journées d'affilée ; `debut` est l'heure du premier jour, `fin` celle du dernier. */
export const localSlotSchema = z.object({ date: z.iso.date(), debut: z.string(), fin: z.string(), jours: z.number().int().min(2).max(60).optional() }).strict();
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

export const REQUEST_SOURCES = ["LIEN", "EMAIL", "COLLE"] as const;
export const REQUEST_STATUSES = ["NOUVELLE", "A_TRAITER", "TRAITEE", "IGNOREE"] as const;
export const REQUEST_READING_STATES = ["A_LIRE", "EN_COURS", "LUE", "A_LIRE_VOUS_MEME", "INDESIRABLE"] as const;
export const REQUEST_LIGHTS = ["VERT", "ORANGE", "ROUGE"] as const;

const contactDto = z.object({ name: z.string().nullable(), email: z.string().nullable(), phone: z.string().nullable(), address: z.string().nullable() }).strict();

/** Ligne de la liste « Demandes » (dirigeant seulement). */
export const clientRequestListItemSchema = z
  .object({
    id: z.uuid(),
    source: z.enum(REQUEST_SOURCES),
    receivedAt: z.string(),
    /** Fuseau du territoire de l'entreprise : l'heure de réception s'affiche à l'heure locale (T4.2). */
    timeZone: z.string(),
    name: z.string().nullable(),
    summary: z.string(),
    status: z.enum(REQUEST_STATUSES),
    readingState: z.enum(REQUEST_READING_STATES),
    light: z.enum(REQUEST_LIGHTS).nullable(),
    attachmentsCount: z.number().int(),
  })
  .strict();
export type ClientRequestListItem = z.infer<typeof clientRequestListItemSchema>;

/** Fiche d'une demande : ce que le client a écrit, ce que Timbak a compris (calculé par le code), la suite. */
export const clientRequestDetailSchema = z
  .object({
    id: z.uuid(),
    source: z.enum(REQUEST_SOURCES),
    receivedAt: z.string(),
    /** Fuseau du territoire de l'entreprise (T4.2). */
    timeZone: z.string(),
    status: z.enum(REQUEST_STATUSES),
    readingState: z.enum(REQUEST_READING_STATES),
    contact: contactDto,
    contactConfirmed: z.boolean(),
    /** Texte libre tel qu'écrit par le client (affiché comme du texte, jamais interprété). */
    wanted: z.string(),
    /** Articles cochés sur le lien, avec la quantité telle que tapée. */
    formItems: z.array(z.object({ label: z.string(), qty: z.string(), unit: z.string().nullable() }).strict()),
    wished: z.object({ kind: z.enum(WISHED_KINDS), date: z.string().nullable(), from: z.string(), to: z.string() }).strict(),
    light: z.enum(REQUEST_LIGHTS).nullable(),
    detail: lightDetailSchema.nullable(),
    quoteId: z.uuid().nullable(),
    clientId: z.uuid().nullable(),
    clientName: z.string().nullable(),
    attachmentsCount: z.number().int(),
  })
  .strict();
export type ClientRequestDetail = z.infer<typeof clientRequestDetailSchema>;

/** Coordonnées vérifiées par le dirigeant (seul lui les confirme). */
export const requestContactInputSchema = z
  .object({
    name: line(1, REQUEST_LIMITS.nameChars),
    email: z
      .union([z.literal(""), z.email().max(REQUEST_LIMITS.emailChars)])
      .nullable()
      .transform((v) => (v ? v.toLowerCase() : null)),
    phone: line(0, REQUEST_LIMITS.phoneChars)
      .nullable()
      .transform((v) => v || null),
    address: line(0, REQUEST_LIMITS.addressChars)
      .nullable()
      .transform((v) => v || null),
  })
  .strict();
export type RequestContactInput = z.infer<typeof requestContactInputSchema>;

/** Réponse proposée au client (GET /requests/:id/reply) : retouchable par le dirigeant avant la mise « À valider ». */
export const requestReplyProposalSchema = z
  .object({
    kind: z.enum(["CRENEAU", "QUESTION", "MERCI"]),
    to: z.email(),
    toName: z.string().nullable(),
    subject: z.string(),
    text: z.string(),
    slot: requestReplySlotSchema.nullable(),
  })
  .strict();
export type RequestReplyProposal = z.infer<typeof requestReplyProposalSchema>;

/** Mise « À valider » : objet et texte (retouchés ou non), et le créneau relu (null sans créneau). */
export const requestReplyInputSchema = z.object({ subject: emailSubjectSchema, text: emailTextSchema, slotStartsAt: z.iso.datetime().nullable() }).strict();
export type RequestReplyInput = z.infer<typeof requestReplyInputSchema>;
export const requestReplyNextSchema = z.object({ actionId: z.uuid() }).strict();
