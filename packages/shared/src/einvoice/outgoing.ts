import type { FrozenInvoice } from "../invoices/frozen.js";
import type { InvoiceKind, LineNature } from "../invoices/constants.js";
import type { StockUnit } from "../stock/units.js";
import type { EinvoiceConnectionState } from "./schemas.js";
import { REFUSAL_REASONS } from "./states.js";

/*
 * Envoi de nos factures par la plateforme (T2.4 étape 3b, ADR-033) : données officielles construites par le code à
 * partir de la copie figée à l'émission, jamais recalculées ; routage, étiquette et « Encaissée » due.
 * Codes officiels (type, unités, exonération, mentions) d'après la doc SuperPDP et EN 16931, à confirmer sur le bac à sable.
 */

/** Centimes → texte décimal à 2 chiffres (« -500 » → « -5.00 »). */
export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error("centsToDecimal : entier attendu");
  const sign = cents < 0 ? "-" : "";
  const a = Math.abs(cents);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

/** Points de base → pourcentage à 2 décimales (« 850 » → « 8.50 »). */
export const bpToPercent = (bp: number): string => centsToDecimal(bp);

/** Millièmes → quantité décimale sans zéros inutiles (« 1500 » → « 1.5 », « -1000 » → « -1 »). */
function milliToDecimal(m: number): string {
  const sign = m < 0 ? "-" : "";
  const a = Math.abs(m);
  const frac = String(a % 1000).padStart(3, "0").replace(/0+$/, "");
  return `${sign}${Math.floor(a / 1000)}${frac ? `.${frac}` : ""}`;
}

/** Unités de mesure officielles (UN/ECE rec. 20). */
export const UNIT_CODES: Record<StockUnit, string> = {
  PIECE: "C62",
  HEURE: "HUR",
  JOUR: "DAY",
  M2: "MTK",
  M3: "MTQ",
  METRE: "MTR",
  KG: "KGM",
  LITRE: "LTR",
  FORFAIT: "C62",
};

const TYPE_CODES: Record<InvoiceKind, number> = { FACTURE: 380, ACOMPTE: 386, AVOIR: 381 };
export const FRANCHISE_EXEMPTION_CODE = "VATEX-FR-FRANCHISE";
export const EN16931_SPEC = "urn:cen.eu:en16931:2017";
const siren = (siret: string | null): string | null => (siret && /^\d{14}$/.test(siret) ? siret.slice(0, 9) : null);

export interface EnInvoiceOptions {
  /** Numéro imprimé, ou « PROVISOIRE » pour la vérification à blanc. */
  number: string;
  /** Adresses électroniques (SIREN en production, adresse de test sur le bac à sable). */
  addresses: { seller: string; buyer: string };
}

type Json = Record<string, unknown>;

/**
 * Données officielles (modèle EN 16931 en JSON, tel que la plateforme le convertit). Une facture de solde garde
 * lignes = total HT : une ligne de quantité −1 par taux pour la part déjà facturée en acomptes (prix net positif,
 * règle BR-27). Même chose pour l'avoir d'un solde (part réglée par les acomptes, non créditée).
 */
export function buildEnInvoice(f: FrozenInvoice, o: EnInvoiceOptions): Json {
  const category = (bp: number) => (!f.chargesVat ? "E" : bp === 0 ? "Z" : "S");
  const vatInfo = (bp: number) => ({ invoiced_item_vat_category_code: category(bp), invoiced_item_vat_rate: bpToPercent(f.chargesVat ? bp : 0) });
  const lines: Json[] = f.lines.map((l, i) => ({
    identifier: String(i + 1),
    invoiced_quantity: milliToDecimal(l.qtyMilli),
    invoiced_quantity_code: UNIT_CODES[l.unit],
    net_amount: centsToDecimal(l.lineTotalCents),
    price_details: { item_net_price: centsToDecimal(l.unitPriceCents) },
    item_information: { name: l.label },
    vat_information: vatInfo(l.vatBp),
  }));
  // Groupes de TVA : en franchise la copie figée n'en a aucun (documentTotals) → un seul groupe E sur tout le HT.
  const groups = f.chargesVat ? f.byRate : [{ vatBp: 0, baseCents: f.totalHtCents, vatCents: 0 }];
  const groupOf = (bp: number) => (f.chargesVat ? bp : 0);
  // Part déjà facturée (acomptes) : écart, groupe par groupe, entre les lignes et la base nette figée.
  const deposits = f.deductions ?? [];
  const label =
    deposits.length > 0 ? `Acomptes déduits : ${deposits.map((d) => d.number).join(", ")}` : f.coveredByDeposits ? "Déjà réglé par les acomptes" : null;
  if (label) {
    const rates = [...new Set(f.lines.map((l) => groupOf(l.vatBp)))];
    for (const bp of rates) {
      const linesBase = f.lines.filter((l) => groupOf(l.vatBp) === bp).reduce((s, l) => s + l.lineTotalCents, 0);
      const netBase = groups.find((r) => r.vatBp === bp)?.baseCents ?? 0;
      const gap = linesBase - netBase;
      if (gap <= 0) continue;
      lines.push({
        identifier: String(lines.length + 1),
        invoiced_quantity: "-1",
        invoiced_quantity_code: "C62",
        net_amount: centsToDecimal(-gap),
        price_details: { item_net_price: centsToDecimal(gap) },
        item_information: { name: label },
        vat_information: vatInfo(bp),
      });
    }
  }
  const vat_break_down = groups.map((r) => ({
    vat_category_code: category(r.vatBp),
    vat_category_rate: bpToPercent(f.chargesVat ? r.vatBp : 0),
    vat_category_taxable_amount: centsToDecimal(r.baseCents),
    vat_category_tax_amount: centsToDecimal(f.chargesVat ? r.vatCents : 0),
    ...(f.chargesVat ? {} : { vat_exemption_reason: f.mentions.franchise ?? "TVA non applicable", vat_exemption_reason_code: FRANCHISE_EXEMPTION_CODE }),
  }));
  const sellerSiren = siren(f.company.siret);
  const address = (a: { addressLine1: string | null; addressLine2: string | null; postalCode: string | null; city: string | null }) => ({
    ...(a.addressLine1 ? { address_line1: a.addressLine1 } : {}),
    ...(a.addressLine2 ? { address_line2: a.addressLine2 } : {}),
    ...(a.postalCode ? { post_code: a.postalCode } : {}),
    ...(a.city ? { city: a.city } : {}),
    country_code: "FR",
  });
  const notes = [
    { subject_code: "PMD", note: f.mentions.latePenalty },
    f.mentions.lateIndemnity ? { subject_code: "PMT", note: f.mentions.lateIndemnity } : null,
    { subject_code: "AAB", note: f.mentions.discount },
    f.note ? { note: f.note } : null,
  ].filter((n): n is { subject_code?: string; note: string } => n !== null);
  const preceding = f.kind === "AVOIR" && f.credited ? [{ reference: f.credited.number, issue_date: f.credited.issuedOn }] : deposits.map((d) => ({ reference: d.number, issue_date: d.issuedOn }));
  const sumLines = lines.reduce((s, l) => s + Math.round(Number(l["net_amount"]) * 100), 0);
  return {
    number: o.number,
    issue_date: f.issuedOn,
    type_code: TYPE_CODES[f.kind],
    currency_code: "EUR",
    ...(f.kind === "AVOIR" ? {} : { payment_due_date: f.dueOn }),
    process_control: { specification_identifier: EN16931_SPEC },
    ...(f.purchaseOrder ? { purchase_order_reference: f.purchaseOrder } : {}),
    ...(preceding.length > 0 ? { preceding_invoice_references: preceding } : {}),
    notes,
    seller: {
      name: f.company.legalName,
      electronic_address: { scheme: "0225", value: o.addresses.seller },
      ...(sellerSiren ? { legal_registration_identifier: { scheme: "0002", value: sellerSiren } } : {}),
      ...(f.company.vatNumber ? { vat_identifier: f.company.vatNumber } : sellerSiren ? { tax_registration_identifier: sellerSiren } : {}),
      postal_address: address(f.company),
    },
    buyer: {
      name: f.client.name,
      electronic_address: { scheme: "0225", value: o.addresses.buyer },
      ...(f.client.siren ? { legal_registration_identifier: { scheme: "0002", value: f.client.siren } } : {}),
      postal_address: address(f.client),
    },
    deliver_to_address: { country_code: "FR" },
    delivery_information: { delivery_date: f.operationDate },
    totals: {
      sum_invoice_lines_amount: centsToDecimal(sumLines),
      total_without_vat: centsToDecimal(f.totalHtCents),
      total_vat_amount: { value: centsToDecimal(f.chargesVat ? f.totalVatCents : 0), currency_code: "EUR" },
      total_with_vat: centsToDecimal(f.totalTtcCents),
      amount_due_for_payment: centsToDecimal(f.totalTtcCents),
    },
    vat_break_down,
    lines,
  };
}

export type EinvoiceRoute = "PLATEFORME" | "EMAIL" | "A_VERIFIER";

/** Par où part une facture : plateforme pour un client pro inscrit, email sinon ; annuaire en panne → à vérifier. */
export function einvoiceRoute(i: {
  connection: EinvoiceConnectionState | null;
  clientKind: "PARTICULIER" | "PROFESSIONNEL" | null;
  clientSiren: string | null;
  directoryActive: boolean | null;
}): EinvoiceRoute {
  if (i.connection !== "ACTIF" || i.clientKind !== "PROFESSIONNEL" || !i.clientSiren) return "EMAIL";
  if (i.directoryActive === null) return "A_VERIFIER";
  return i.directoryActive ? "PLATEFORME" : "EMAIL";
}

export const OUTGOING_STATES = ["EN_ATTENTE", "ANNULE", "INCERTAIN", "DEPOSEE", "PAS_ENVOYEE"] as const;
export type OutgoingState = (typeof OUTGOING_STATES)[number];
export const OUTGOING_LABELS = ["PAS_ENVOYEE", "EN_COURS", "A_VERIFIER", "DEPOSEE", "RECUE", "APPROUVEE", "REFUSEE", "REJETEE"] as const;
export type OutgoingLabel = (typeof OUTGOING_LABELS)[number];
const REJECTED = ["api:invalid", "api:rejected", "fr:213", "fr:501"];

/** Étiquette d'après l'ensemble des statuts lus (ce n'est pas une machine à états) : rejet, puis refus, puis le reste. */
export function outgoingLabel(state: OutgoingState | null, codes: readonly string[]): OutgoingLabel | null {
  if (state === null) return null;
  if (state === "EN_ATTENTE") return "EN_COURS";
  if (state === "INCERTAIN") return "A_VERIFIER";
  if (state === "PAS_ENVOYEE" || state === "ANNULE") return "PAS_ENVOYEE";
  const has = (c: string) => codes.includes(c);
  if (REJECTED.some(has)) return "REJETEE";
  if (has("fr:210")) return "REFUSEE";
  if (has("fr:205")) return "APPROUVEE";
  if (["fr:202", "fr:203", "fr:204"].some(has)) return "RECUE";
  return "DEPOSEE";
}

export type OutgoingInfo = { label: OutgoingLabel; reason: string | null; note: string | null; canSend: boolean; paymentReported: boolean };

/** Ce que l'écran montre d'une facture envoyée par la plateforme : étiquette, motif en mots simples, note du client. */
export function outgoingInfo(
  v: {
    state: OutgoingState;
    failure: string | null;
    codes: readonly string[];
    lastReason: { code: string; reasonCode: string | null; note: string | null } | null;
    /** Au moins un « Encaissée » parti pour cette facture. */
    paymentReported?: boolean;
    /** Dépôt réclamé il y a moins de 2 minutes : l'appel est sans doute encore en cours. */
    inFlight?: boolean;
  } | null,
): OutgoingInfo | null {
  if (v === null) return null;
  const label = v.state === "INCERTAIN" && v.inFlight ? "EN_COURS" : outgoingLabel(v.state, v.codes);
  if (label === null) return null;
  let reason: string | null = null;
  let note: string | null = null;
  if (label === "REFUSEE") {
    const known = Object.values(REFUSAL_REASONS).find((r) => r.code === v.lastReason?.reasonCode);
    reason = known ? `Le client dit : ${known.label.charAt(0).toLowerCase()}${known.label.slice(1)}.` : "Le client a refusé la facture.";
    note = v.lastReason?.note ?? null;
  } else if (label === "REJETEE") {
    reason = "La plateforme a rejeté la facture.";
    note = v.lastReason?.note ?? null;
  } else if (label === "PAS_ENVOYEE") {
    reason = v.failure;
  }
  return { label, reason, note, canSend: label === "PAS_ENVOYEE", paymentReported: v.paymentReported ?? false };
}

/**
 * « Encaissée » à signaler : TVA due à l'encaissement (prestations, acomptes), pas si l'entreprise a opté pour les
 * débits, jamais pour un avoir, seulement une facture déposée (FAQ impots.gouv du 01/09/2026, franchise comprise).
 */
export function paymentReportDue(i: { kind: InvoiceKind; natures: readonly LineNature[]; vatOnDebits: boolean; deposited: boolean }): boolean {
  if (!i.deposited || i.kind === "AVOIR" || i.vatOnDebits) return false;
  return i.kind === "ACOMPTE" || i.natures.includes("SERVICE");
}

const EXPLAIN: [RegExp, string][] = [
  [/siren|siret|legal registration|BT-30|BT-47/i, "Le numéro SIREN du client n'est pas reconnu."],
  [/electronic address|endpoint|BT-49|BT-34|directory|annuaire/i, "L'adresse de facturation du client n'est pas reconnue par la plateforme."],
  [/total|amount|BR-CO|sum/i, "Les totaux de la facture ne tombent pas juste."],
  [/vat|tva|BT-118|BT-119|BT-121|exemption/i, "Les informations de TVA sont incomplètes ou incohérentes."],
  [/address|post_code|city|BT-3[5-9]|BT-5[0-5]/i, "Une adresse est incomplète."],
];
const UNKNOWN = "Une information obligatoire manque ou est mal écrite.";

/** Messages de la plateforme → phrases simples, sans doublon ; le texte d'origine n'est jamais montré. */
export function explainValidation(messages: readonly string[]): string[] {
  // Appelée sur un refus : sans message lisible, la phrase générique (jamais « aucun problème »).
  if (messages.length === 0) return [UNKNOWN];
  const out: string[] = [];
  for (const m of messages) {
    const hit = EXPLAIN.find(([re]) => re.test(m))?.[1] ?? UNKNOWN;
    if (!out.includes(hit)) out.push(hit);
  }
  return out;
}
