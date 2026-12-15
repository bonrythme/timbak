import { normalizeName } from "@timbak/shared";

/**
 * Développement et tests de bout en bout uniquement (`MISTRAL_MODE=fake`) : avis simulé sur une pièce déposée
 * (T3.3 étape 2), choisi d'après le nom de la pièce donné dans les consignes : « illisible » → ILLISIBLE,
 * « verifier » → A_VERIFIER, « echec » → fournisseur indisponible, sinon OK.
 */
export const FAKE_PIECE_SCHEMA = "avis_piece";
const PIECE = /Pièce attendue : « ([^»]*) »/;

export function fakePieceVerdict(instructions: string): { ok: true; json: object } | { ok: false; reason: "INDISPONIBLE" } {
  const label = normalizeName(PIECE.exec(instructions)?.[1] ?? "");
  if (/echec/.test(label)) return { ok: false, reason: "INDISPONIBLE" };
  const verdict = /illisible/.test(label) ? "ILLISIBLE" : /verifier/.test(label) ? "A_VERIFIER" : "OK";
  const motif = verdict === "OK" ? "La pièce semble correspondre." : verdict === "ILLISIBLE" ? "Le fichier est trop flou pour être lu." : "Ce n'est peut-être pas la pièce attendue.";
  return { ok: true, json: { verdict, motif, dateVisible: null, adresseVisible: null } };
}
