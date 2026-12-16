import { z } from "zod";
import { VAT_CATEGORIES } from "../catalog/schemas.js";
import { STOCK_UNITS, isWholeForUnit } from "../stock/units.js";
import { CLIENT_KINDS } from "../invoices/constants.js";
import { sirenValid } from "../invoices/identifiers.js";
import { QUOTE_LIMITS } from "./limits.js";
import { lastEmailSchema } from "./sending.js";
import { QUOTE_DISPLAY_STATES, QUOTE_STATUSES } from "./status.js";

/**
 * Caractères refusés, alignés sur les contrôles de la base (`[[:cntrl:]]` en une ligne, retour à la ligne permis en
 * multi-ligne) : codes 0–31, 127 et 128–159. La tabulation (copier-coller d'un tableur) devient une espace.
 */
// eslint-disable-next-line no-control-regex
export const QUOTE_TEXT_FORBIDDEN_MULTILINE = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
// eslint-disable-next-line no-control-regex
export const QUOTE_TEXT_FORBIDDEN_ONE_LINE = /[\u0000-\u001f\u007f-\u009f]/;
export const docText = (min: number, max: number, multiline = false) =>
  z
    .string()
    .transform((v) => v.replace(/\t/g, " ").replace(/\r\n?/g, "\n"))
    .pipe(
      z
        .string()
        .trim()
        .min(min)
        .max(max)
        .refine((v) => !(multiline ? QUOTE_TEXT_FORBIDDEN_MULTILINE : QUOTE_TEXT_FORBIDDEN_ONE_LINE).test(v), "caractère interdit"),
    );
/** Texte facultatif : vide → null. */
export const docOptText = (max: number, multiline = false) =>
  docText(0, max, multiline)
    .nullable()
    .transform((v) => (v ? v : null));

export const clientInputSchema = z
  .object({
    name: docText(1, 120),
    email: z
      .union([z.literal(""), z.email().max(254)])
      .nullable()
      .transform((v) => (v ? v : null)),
    phone: docOptText(20),
    addressLine1: docOptText(120),
    addressLine2: docOptText(120),
    postalCode: docOptText(10),
    city: docOptText(80),
    /** T2.3 : particulier ou professionnel (vide pour les fiches d'avant), SIREN du professionnel (clé vérifiée). */
    kind: z.enum(CLIENT_KINDS).nullable().default(null),
    siren: z
      .string()
      .transform((v) => v.replace(/\s/g, ""))
      .pipe(z.union([z.literal(""), z.string().refine(sirenValid, "SIREN invalide")]))
      .nullable()
      .default(null)
      .transform((v) => (v ? v : null)),
    /** T2.4 3c : pays du client (code à deux lettres), France par défaut. Hors France : déclaré à part pour l'instant. */
    country: z.string().regex(/^[A-Z]{2}$/, "Code pays invalide").default("FR"),
  })
  .strict()
  .refine((c) => c.siren === null || c.kind === "PROFESSIONNEL", { message: "SIREN réservé à un client professionnel", path: ["siren"] });
export type ClientInput = z.infer<typeof clientInputSchema>;

export const clientDtoSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    addressLine1: z.string().nullable(),
    addressLine2: z.string().nullable(),
    postalCode: z.string().nullable(),
    city: z.string().nullable(),
    /** Vide pour une fiche d'avant T2.3 : à choisir avant la première facture. */
    kind: z.enum(CLIENT_KINDS).nullable(),
    siren: z.string().nullable(),
    country: z.string(),
    archived: z.boolean(),
    /** T4.3 1b (ADR-048) : anonymisé par le dirigeant, plus jamais modifiable. */
    anonymizedAt: z.string().nullable(),
  })
  .strict();
export type ClientDto = z.infer<typeof clientDtoSchema>;

const validityDays = z.number().int().min(QUOTE_LIMITS.minValidityDays).max(QUOTE_LIMITS.maxValidityDays);
const depositBp = z.number().int().min(1).max(QUOTE_LIMITS.maxDepositBp).nullable();

export const quoteSettingsSchema = z
  .object({
    validityDays,
    paymentTerms: docText(0, 300),
    depositBp,
    freeQuote: z.boolean(),
    insurerName: docOptText(120),
    insurancePolicy: docOptText(120),
    insuranceArea: docOptText(120),
  })
  .strict();
export type QuoteSettings = z.infer<typeof quoteSettingsSchema>;
export const DEFAULT_QUOTE_SETTINGS: QuoteSettings = Object.freeze({
  validityDays: 30,
  paymentTerms: "Paiement à réception de facture.",
  depositBp: null,
  freeQuote: true,
  insurerName: null,
  insurancePolicy: null,
  insuranceArea: null,
});

export const quoteLineInputSchema = z
  .object({
    catalogItemId: z.uuid().nullable(),
    label: docText(1, 200),
    unit: z.enum(STOCK_UNITS),
    qtyMilli: z.number().int().min(QUOTE_LIMITS.minQtyMilli).max(QUOTE_LIMITS.maxQtyMilli),
    unitPriceCents: z.number().int().min(0).max(QUOTE_LIMITS.maxUnitPriceCents),
    vatCategory: z.enum(VAT_CATEGORIES),
  })
  .strict()
  .refine((l) => isWholeForUnit(l.qtyMilli, l.unit), { message: "nombre entier attendu pour cette unité", path: ["qtyMilli"] });
export type QuoteLineInput = z.infer<typeof quoteLineInputSchema>;

export const quoteDraftInputSchema = z
  .object({
    clientId: z.uuid().nullable(),
    site: docOptText(300, true),
    note: docOptText(1_000, true),
    validityDays,
    depositBp,
    lines: z.array(quoteLineInputSchema).max(QUOTE_LIMITS.maxLines),
  })
  .strict();
export type QuoteDraftInput = z.infer<typeof quoteDraftInputSchema>;

export const SIGN_BLOCKERS = ["SIGNATURE_MANQUANTE", "TAUX_A_CONFIRMER", "TVA_INDISPONIBLE", "SANS_CLIENT", "CLIENT_ANONYMISE", "SANS_LIGNE", "IDENTITE_MANQUANTE"] as const;
export type SignBlocker = (typeof SIGN_BLOCKERS)[number];

const cents = z.number().int().min(0);
export const rateTotalSchema = z.object({ vatBp: z.number().int(), baseCents: cents, vatCents: cents }).strict();

export const quoteLineDtoSchema = z
  .object({
    catalogItemId: z.uuid().nullable(),
    label: z.string(),
    unit: z.enum(STOCK_UNITS),
    qtyMilli: z.number().int(),
    unitPriceCents: cents,
    vatCategory: z.enum(VAT_CATEGORIES),
    /** Taux en vigueur (brouillon) ou figé (signé) ; null si les taux ne sont pas confirmés. */
    vatBp: z.number().int().nullable(),
    lineTotalCents: cents,
  })
  .strict();

export const quoteListItemDtoSchema = z
  .object({
    id: z.uuid(),
    number: z.string().nullable(),
    status: z.enum(QUOTE_STATUSES),
    displayState: z.enum(QUOTE_DISPLAY_STATES),
    clientName: z.string().nullable(),
    totalTtcCents: cents,
    updatedAt: z.string(),
    signedAt: z.string().nullable(),
    validUntil: z.string().nullable(),
  })
  .strict();
export type QuoteListItemDto = z.infer<typeof quoteListItemDtoSchema>;
export const quoteListDtoSchema = z.object({ quotes: z.array(quoteListItemDtoSchema) }).strict();

export const quoteDetailDtoSchema = z
  .object({
    id: z.uuid(),
    number: z.string().nullable(),
    status: z.enum(QUOTE_STATUSES),
    displayState: z.enum(QUOTE_DISPLAY_STATES),
    client: clientDtoSchema.nullable(),
    site: z.string().nullable(),
    note: z.string().nullable(),
    validityDays,
    depositBp,
    lines: z.array(quoteLineDtoSchema),
    /** false : entreprise sans TVA (mention 293 B). */
    chargesVat: z.boolean(),
    /** false : taux pas encore confirmés, la TVA ne peut pas être calculée. */
    vatKnown: z.boolean(),
    byRate: z.array(rateTotalSchema),
    totalHtCents: cents,
    totalVatCents: cents,
    totalTtcCents: cents,
    depositCents: cents.nullable(),
    signedAt: z.string().nullable(),
    validUntil: z.string().nullable(),
    signBlockers: z.array(z.enum(SIGN_BLOCKERS)),
    hasPdf: z.boolean(),
    replacedByQuoteId: z.uuid().nullable(),
    /** Facture en cours de ce devis (brouillon : numéro null), ou null s'il n'est pas facturé (T2.3). */
    invoice: z.object({ id: z.uuid(), number: z.string().nullable() }).strict().nullable(),
    /** Factures d'acompte de ce devis (brouillons compris), dans l'ordre de création (T2.3 étape 2). */
    deposits: z
      .array(z.object({ id: z.uuid(), number: z.string().nullable(), totalTtcCents: z.number().int().nullable(), state: z.enum(["BROUILLON", "A_PAYER", "EN_RETARD", "PAYEE", "ANNULEE_PAR_AVOIR", "A_REMBOURSER"]) }).strict()),
    updatedAt: z.string(),
    /** Dernière modification voulue (T3.2, ADR-039) : la base de la garde de version des brouillons. */
    editedAt: z.string(),
    /** Identifiant local du brouillon s'il a été créé sur un appareil (T3.2), sinon null. */
    localDraftId: z.uuid().nullable(),
    /** Heure du serveur à la réponse (T3.2) : l'appareil en déduit l'écart de son horloge. */
    serverTime: z.string(),
    /** Dernier envoi réussi au client (T2.2 étape 2). */
    lastEmail: lastEmailSchema.nullable(),
  })
  .strict();
export type QuoteDetailDto = z.infer<typeof quoteDetailDtoSchema>;

export const acceptResultDtoSchema = z
  .object({
    alreadyAccepted: z.boolean(),
    reserved: z.array(z.object({ label: z.string(), unit: z.enum(STOCK_UNITS), qtyMilli: z.number().int() }).strict()),
    toOrder: z.array(z.object({ label: z.string(), unit: z.enum(STOCK_UNITS), missingMilli: z.number().int() }).strict()),
    /** Dossier administratif ouvert (ou déjà ouvert) pour ce devis, null si aucune liste de pièces n'est liée (T3.3). */
    folderId: z.uuid().nullable(),
  })
  .strict();
export type AcceptResultDto = z.infer<typeof acceptResultDtoSchema>;

/** Signature : ce que le dirigeant a vu à l'aperçu (garde-fou contre une signature d'un devis modifié entre-temps). */
export const signRequestSchema = z.object({ updatedAt: z.iso.datetime(), totalTtcCents: z.number().int().min(0) }).strict();
export type SignRequest = z.infer<typeof signRequestSchema>;

export const QUOTE_ERRORS = [
  "INTROUVABLE",
  "CLIENT_INTROUVABLE",
  "ARTICLE_INTROUVABLE",
  "PAS_UN_BROUILLON",
  "CORRECTION",
  "STATUT_INCOMPATIBLE",
  "TOTAL_TROP_GRAND",
  "DEVIS_CHANGE",
  "STOCK_HORS_BORNES",
  "PAS_ENVOYABLE",
  "ENVOI_EN_COURS",
  "DICTEE_INCOMPRISE",
  "DICTEE_EN_PAUSE",
  "DICTEE_INDISPONIBLE",
  ...SIGN_BLOCKERS,
] as const;
export type QuoteError = (typeof QUOTE_ERRORS)[number];
