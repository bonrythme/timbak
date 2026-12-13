import type { NafNomenclature, PartialIdentity } from "@timbak/shared";
import { z } from "zod";

/**
 * Seul point d'entrée vers l'annuaire officiel des entreprises (API Sirene de l'INSEE, CLAUDE.md §8, ADR-021).
 * API Sirene 3.11 : GET https://api.insee.fr/api-sirene/3.11/siret/{siret}, clé du portail INSEE dans l'en-tête
 * `X-INSEE-Api-Key-Integration`, 30 requêtes par minute (data.gouv.fr et insee.fr consultés le 2026-12-13).
 * Seuls raison sociale, adresse, forme juridique, code d'activité, état et date de création sont lus (règle 5).
 */
export interface CompanyDirectory {
  lookup(siret: string): Promise<DirectoryResult>;
}

export type DirectoryResult =
  | { status: "FOUND" | "MASKED" | "CLOSED"; identity: PartialIdentity; activityStart: string | null }
  | { status: "NOT_FOUND" | "UNAVAILABLE" };

export const SIRENE_BASE_URL = "https://api.insee.fr/api-sirene/3.11";
const MAX_TEXT = 200;

const str = z.string().nullish();
const responseSchema = z.object({
  etablissement: z.object({
    siret: z.string(),
    dateCreationEtablissement: str,
    uniteLegale: z.object({
      dateCreationUniteLegale: str,
      denominationUniteLegale: str,
      nomUniteLegale: str,
      nomUsageUniteLegale: str,
      prenomUsuelUniteLegale: str,
      categorieJuridiqueUniteLegale: str,
    }),
    adresseEtablissement: z.object({
      numeroVoieEtablissement: str,
      indiceRepetitionEtablissement: str,
      typeVoieEtablissement: str,
      libelleVoieEtablissement: str,
      complementAdresseEtablissement: str,
      codePostalEtablissement: str,
      libelleCommuneEtablissement: str,
    }),
    periodesEtablissement: z
      .array(
        z.object({
          dateFin: str,
          etatAdministratifEtablissement: str,
          activitePrincipaleEtablissement: str,
          nomenclatureActivitePrincipaleEtablissement: str,
        }),
      )
      .min(1),
  }),
});

/** Valeur diffusée : ni vide, ni masquée (« [ND] » = non diffusible). */
function shown(v: string | null | undefined): string | null {
  // Caractères de contrôle retirés : ces textes s'affichent et s'impriment tels quels.
  // eslint-disable-next-line no-control-regex
  const t = v?.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/ {2,}/g, " ").trim();
  return t && !t.includes("[ND]") ? t : null;
}
const clip = (v: string) => v.slice(0, MAX_TEXT);

/** Date passée réelle, à partir de 1900 (une entreprise peut être bien plus ancienne que l'an 2000). */
function pastDate(v: string | null): string | null {
  if (!v || !/^(19|20)\d{2}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

/** Nomenclatures reconnues. La valeur exacte annoncée pour la NAF 2025 sera confirmée au 1er janvier 2027. */
function nomenclature(v: string | null): NafNomenclature | null {
  if (v === "NAFRev2") return "NAFRev2";
  if (v !== null && /^(NAF2025|NAF25|NAFRev2\.1)$/.test(v)) return "NAF2025";
  return null;
}

function toResult(body: z.infer<typeof responseSchema>): DirectoryResult {
  const e = body.etablissement;
  const ul = e.uniteLegale;
  const a = e.adresseEtablissement;
  const current = e.periodesEtablissement.find((p) => !p.dateFin) ?? e.periodesEtablissement[0]!;

  const person = [shown(ul.prenomUsuelUniteLegale), shown(ul.nomUsageUniteLegale) ?? shown(ul.nomUniteLegale)].filter(Boolean).join(" ");
  const legalName = shown(ul.denominationUniteLegale) ?? (person || null);
  const street = [a.numeroVoieEtablissement, a.indiceRepetitionEtablissement, a.typeVoieEtablissement, a.libelleVoieEtablissement].map(shown);
  const line1 = shown(a.libelleVoieEtablissement) ? street.filter(Boolean).join(" ") : null;
  const naf = shown(current.activitePrincipaleEtablissement);
  const nomen = nomenclature(shown(current.nomenclatureActivitePrincipaleEtablissement));
  // Début d'activité = création de l'entreprise : un déménagement crée un nouvel établissement, pas une nouvelle activité.
  const start = pastDate(shown(ul.dateCreationUniteLegale) ?? shown(e.dateCreationEtablissement));

  const identity: PartialIdentity = { siret: e.siret };
  if (legalName) identity.legalName = clip(legalName);
  if (line1) identity.addressLine1 = clip(line1);
  const line2 = shown(a.complementAdresseEtablissement);
  identity.addressLine2 = line2 ? clip(line2) : null;
  const postal = shown(a.codePostalEtablissement);
  if (postal && /^\d{5}$/.test(postal)) identity.postalCode = postal;
  const city = shown(a.libelleCommuneEtablissement);
  if (city) identity.city = city.slice(0, 100);
  const form = shown(ul.categorieJuridiqueUniteLegale);
  if (form && /^\d{4}$/.test(form)) identity.legalFormCode = form;
  if (naf && nomen && /^\d{2}\.?\d{2}[A-Z]$/.test(naf)) {
    identity.nafCode = naf;
    identity.nafNomenclature = nomen;
  }

  const activityStart = start;
  if (current.etatAdministratifEtablissement === "F") return { status: "CLOSED", identity, activityStart };
  const complete = ["legalName", "addressLine1", "postalCode", "city", "legalFormCode"].every((k) => k in identity);
  return { status: complete ? "FOUND" : "MASKED", identity, activityStart };
}

export function createSireneDirectory(opts: {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  baseUrl?: string;
  /** Signale une réponse anormale (code HTTP ou type de panne seulement, jamais la clé ni le message). */
  onIssue?: (what: string) => void;
}): CompanyDirectory {
  const report = opts.onIssue ?? (() => {});
  const fetchFn = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const baseUrl = opts.baseUrl ?? SIRENE_BASE_URL;
  return {
    async lookup(siret) {
      if (!/^\d{14}$/.test(siret)) return { status: "NOT_FOUND" };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchFn(`${baseUrl}/siret/${siret}`, {
          method: "GET",
          headers: { "X-INSEE-Api-Key-Integration": opts.apiKey, accept: "application/json" },
          signal: controller.signal,
          // Une redirection renverrait l'en-tête de clé vers une autre adresse.
          redirect: "error",
        });
        if (res.status === 404) return { status: "NOT_FOUND" };
        // 403 sur un établissement : non diffusible. Le dirigeant complète lui-même.
        if (res.status === 403) {
          report("statut 403");
          return { status: "MASKED", identity: { siret }, activityStart: null };
        }
        if (res.status !== 200) {
          report(`statut ${res.status}`);
          return { status: "UNAVAILABLE" };
        }
        const parsed = responseSchema.safeParse(await res.json());
        if (parsed.success) return toResult(parsed.data);
        report("réponse illisible");
        return { status: "UNAVAILABLE" };
      } catch {
        report(controller.signal.aborted ? "délai dépassé" : "réseau");
        // Ni le message ni la cause ne sont repris : ils pourraient contenir la clé.
        return { status: "UNAVAILABLE" };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Annuaire coupé (aucune clé configurée) : l'écran propose directement la saisie manuelle. */
export const offDirectory: CompanyDirectory = { lookup: async () => ({ status: "UNAVAILABLE" }) };
