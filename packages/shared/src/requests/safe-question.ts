/*
 * La question courte de l'assistant peut devenir le texte d'un email au client (T4.1 étape 2, PR 2b). Elle naît d'un
 * contenu venu de l'extérieur : le code refuse tout lien, adresse email, numéro ou texte long, et met une phrase fixe.
 */
export const SAFE_QUESTION_FALLBACK = "Pouvez-vous me préciser votre besoin ?";
const MAX = 200;

export function safeQuestion(q: string | null | undefined): string {
  const t = (q ?? "").trim();
  if (t.length === 0 || t.length > MAX) return SAFE_QUESTION_FALLBACK;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f<>]/.test(t)) return SAFE_QUESTION_FALLBACK;
  if (/@|https?:|www\.|\.(fr|com|net|org|re|io|eu)\b/i.test(t)) return SAFE_QUESTION_FALLBACK;
  if (/(\d[\s.\-]?){6,}/.test(t)) return SAFE_QUESTION_FALLBACK;
  return t;
}
