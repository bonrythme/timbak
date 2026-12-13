/** Catégories juridiques INSEE courantes, en clair. Liste fermée : le reste s'affiche « Autre forme ». */
export const LEGAL_FORMS = [
  { code: "1000", label: "Entrepreneur individuel" },
  { code: "5498", label: "EURL" },
  { code: "5499", label: "SARL" },
  { code: "5710", label: "SAS" },
  { code: "5720", label: "SASU" },
  { code: "5202", label: "SNC" },
  { code: "6540", label: "SCI" },
  { code: "9220", label: "Association" },
  { code: "0000", label: "Autre forme" },
] as const;

export function legalFormLabel(code: string): string {
  return LEGAL_FORMS.find((f) => f.code === code)?.label ?? "Autre forme";
}
