import type { ExpenseCategory, NotExpenseReason } from "./categories.js";

/*
 * T2.6 étape 2 (ADR-037) — mots connus : une proposition simple (jamais « sûre »), sans TVA. `URSSAF` n'est proposé en
 * « pas un frais » que pour une micro-entreprise (ailleurs, ce peut être des charges du personnel).
 */
type Rule = readonly [phrases: readonly string[], category: ExpenseCategory, reason: NotExpenseReason | null];
const RULES: readonly Rule[] = [
  [["DGFIP", "IMPOT", "IMPOTS", "TRESOR PUBLIC", "FINANCES PUBLIQUES"], "PAS_UN_FRAIS", "COTISATIONS_IMPOTS"],
  [["COTIS CARTE", "COTISATION CARTE", "COMMISSION", "COMMISSIONS", "AGIOS", "FRAIS TENUE", "FRAIS BANCAIRES", "FRAIS CARTE", "INTERETS DEBITEURS"], "BANQUE", null],
  [["TOTAL", "TOTALENERGIES", "ESSO", "SHELL", "AVIA", "STATION", "CARBURANT", "PEAGE", "AUTOROUTES", "SANEF", "APRR", "PARKING", "SNCF", "AIR AUSTRAL"], "VEHICULE", null],
  [["ORANGE", "SFR", "FREE", "BOUYGUES", "ZEOP", "OUTREMER TELECOM"], "TELEPHONE", null],
  [["AXA", "MAAF", "MACIF", "MATMUT", "ALLIANZ", "GROUPAMA", "GENERALI", "MMA", "HISCOX", "ASSURANCE", "ASSURANCES"], "ASSURANCES", null],
  [["EDF", "ENGIE", "LOYER", "EAU", "CISE", "RUNEO"], "LOCAL", null],
  [["GOOGLE", "MICROSOFT", "ADOBE", "OVH", "APPLE COM"], "LOGICIELS", null],
  [["LEROY MERLIN", "BRICOMAN", "BRICO DEPOT", "CEDEO", "REXEL", "MR BRICOLAGE"], "MATERIAUX", null],
];

const has = (label: string, phrase: string) => ` ${label} `.includes(` ${phrase} `);

export function keywordSuggestion(normalized: string, isMicro: boolean): { category: ExpenseCategory; notReason: NotExpenseReason | null } | null {
  if (isMicro && has(normalized, "URSSAF")) return { category: "PAS_UN_FRAIS", notReason: "COTISATIONS_IMPOTS" };
  for (const [phrases, category, notReason] of RULES) if (phrases.some((p) => has(normalized, p))) return { category, notReason };
  return null;
}
