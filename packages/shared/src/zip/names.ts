/*
 * Noms de fichiers dans une archive ZIP (T3.3 PR 2b, ADR-042), partagés depuis « Classeur » (ADR-043) : logique pure,
 * réexportée par `apps/api/src/zip/store-zip.ts`.
 */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_NAME = 120;

/** Nom de fichier sûr dans une archive : jamais de dossier ni de remontée, ni nom réservé Windows ; emoji et accents gardés. */
export function safeZipName(raw: string): string {
  const parts = raw.split(/[\\/]+/).filter((p) => p !== "" && p !== "." && p !== "..");
  let s = parts.join("_").normalize("NFC");
  s = s.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  if (!s) s = "fichier";
  if (RESERVED.test(s)) s = `_${s}`;
  if (Array.from(s).length > MAX_NAME) {
    const dot = s.lastIndexOf(".");
    const ext = dot > 0 && s.length - dot <= 6 ? s.slice(dot) : "";
    const chars = Array.from(ext ? s.slice(0, dot) : s);
    s = chars.slice(0, MAX_NAME - ext.length).join("").trimEnd() + ext;
  }
  return s;
}

/** Départage les doublons (sans tenir compte de la casse) : « nom (2).ext », « nom (3).ext »… */
export function uniqueZipNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.map((n) => {
    const dot = n.lastIndexOf(".");
    const [base, ext] = dot > 0 ? [n.slice(0, dot), n.slice(dot)] : [n, ""];
    let out = n;
    for (let i = 2; seen.has(out.toLowerCase()); i++) out = `${base} (${i})${ext}`;
    seen.add(out.toLowerCase());
    return out;
  });
}

/** Chemin dans l'archive : chaque morceau passe par `safeZipName`, aucun « / » ne vient d'un nom. */
export function zipPath(parts: readonly string[]): string {
  return parts.map((p) => safeZipName(p)).join("/");
}
