import type { StockUnit } from "../stock/units.js";
import type { RateTotal } from "./totals.js";

/** Identité de l'entreprise et réglages des devis, recopiés à la signature : le PDF ne change pas si la fiche change. */
export interface CompanySnapshot {
  legalName: string;
  /** Entrepreneur individuel : « EI » à côté du nom (obligatoire depuis 2022). */
  isIndividual: boolean;
  legalFormLabel: string | null;
  addressLine1: string;
  addressLine2: string | null;
  postalCode: string;
  city: string;
  siret: string | null;
  paymentTerms: string;
  freeQuote: boolean;
  insurerName: string | null;
  insurancePolicy: string | null;
  insuranceArea: string | null;
}

export interface ClientSnapshot {
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
}

export interface FrozenLine {
  label: string;
  unit: StockUnit;
  qtyMilli: number;
  unitPriceCents: number;
  vatBp: number;
  lineTotalCents: number;
}

/** Tout ce qu'imprime le PDF d'un devis signé, figé dans la même transaction que la signature. */
export interface FrozenQuote {
  number: string;
  /** Date de signature à Paris (`AAAA-MM-JJ`). */
  signedOn: string;
  signedAtIso: string;
  validUntil: string;
  company: CompanySnapshot;
  client: ClientSnapshot;
  site: string | null;
  note: string | null;
  lines: FrozenLine[];
  chargesVat: boolean;
  byRate: RateTotal[];
  totalHtCents: number;
  totalVatCents: number;
  totalTtcCents: number;
  depositBp: number | null;
  depositCents: number | null;
}
