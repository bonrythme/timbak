import type { QuoteDraftInput, QuoteListItemDto } from "@timbak/shared";
import type { LocalDraft, ScopedStore } from "./store.js";

/*
 * T3.2 (ADR-039, § 6) — brouillons de devis : tout brouillon, même fait en ligne, est d'abord écrit sur
 * l'appareil puis synchronisé (un seul chemin). Le moteur (sync.ts) l'envoie.
 */

/** Écrit la saisie du dirigeant sur l'appareil ; le devis et la version du serveur déjà connus sont gardés. */
export async function saveLocalDraft(
  store: ScopedStore,
  d: { localDraftId: string; quoteId: string | null; input: QuoteDraftInput; baseEditedAt: string | null },
  nowMs: number,
): Promise<LocalDraft> {
  const saved = await store.drafts.modify(d.localDraftId, (cur) => nextDraft(cur, d, nowMs));
  return saved!;
}

function nextDraft(cur: LocalDraft | null, d: { localDraftId: string; quoteId: string | null; input: QuoteDraftInput; baseEditedAt: string | null }, nowMs: number): LocalDraft {
  // Un abandon est une décision du dirigeant : la saisie est gardée, rien ne repart seul.
  const abandoned = cur?.state === "PAS_ENREGISTRE" && cur.problem === "BROUILLON_ABANDONNE";
  const next: LocalDraft = {
    localDraftId: d.localDraftId,
    quoteId: cur?.quoteId ?? d.quoteId,
    input: d.input,
    // Toujours croissante, même si l'horloge du téléphone recule.
    editedAtLocal: Math.max(nowMs, (cur?.editedAtLocal ?? 0) + 1),
    baseEditedAt: cur ? cur.baseEditedAt : d.baseEditedAt,
    dirty: true,
    state: abandoned ? "PAS_ENREGISTRE" : "A_SYNCHRONISER",
    // La mention d'une copie reste ; un refus corrigé (client retiré, etc.) s'efface à la modification.
    problem: abandoned ? cur.problem : cur?.copyOf ? cur.problem : null,
    copyOf: cur?.copyOf ?? null,
    attempts: 0,
    nextTryAt: 0,
  };
  return next;
}

/** « Le garder comme nouveau brouillon » (après un abandon) : nouvel identifiant, rien du devis d'avant. */
export async function keepAsNewDraft(store: ScopedStore, localDraftId: string, nowMs: number, newId: () => string = () => crypto.randomUUID()): Promise<LocalDraft> {
  const cur = await store.drafts.get(localDraftId);
  if (!cur) throw new Error("brouillon introuvable");
  const fresh: LocalDraft = { ...cur, localDraftId: newId(), quoteId: null, baseEditedAt: null, editedAtLocal: Math.max(nowMs, cur.editedAtLocal + 1), dirty: true, state: "A_SYNCHRONISER", problem: null, copyOf: null, attempts: 0, nextTryAt: 0 };
  await store.drafts.put(fresh);
  await store.drafts.remove(localDraftId);
  return fresh;
}

/** Mention ambre d'un brouillon de l'appareil, ou null s'il est à jour sur le serveur. */
export function localDraftNotice(d: LocalDraft): string | null {
  if (d.state === "PAS_ENREGISTRE") {
    if (d.problem === "BROUILLON_ABANDONNE") return "Pas enregistré — ce brouillon avait été abandonné";
    if (d.problem === "CLIENT_INTROUVABLE") return "Pas enregistré — ce client n'existe plus, choisissez-en un autre";
    if (d.problem === "ARTICLE_INTROUVABLE") return "Pas enregistré — un article n'existe plus dans votre catalogue";
    if (d.problem === "TOUJOURS_PAS_PARTI") return "Toujours pas parti : vérifiez votre réseau";
    return "Pas enregistré — vérifiez ce brouillon";
  }
  if (d.copyOf && d.problem === "VERSION_PLUS_RECENTE") return "Copie faite hors ligne — une version plus récente existait";
  if (d.copyOf && d.problem === "PAS_UN_BROUILLON") return "Ce devis a été signé entre-temps : vos changements sont dans cette copie";
  if (d.dirty) return "Enregistré sur l'appareil — sera envoyé au retour du réseau";
  return null;
}

export type QuoteRow = { kind: "server"; quote: QuoteListItemDto; local: LocalDraft | null } | { kind: "local"; draft: LocalDraft };

/**
 * « Mes devis » : devis du serveur (ou en cache) et brouillons de l'appareil, sans doublon. Un brouillon déjà
 * envoyé se range sous son devis ; ceux qui ne le sont pas encore viennent en tête, le plus récent d'abord.
 */
export function mergeQuoteList(server: QuoteListItemDto[], locals: LocalDraft[]): QuoteRow[] {
  const byQuote = new Map(locals.filter((d) => d.quoteId).map((d) => [d.quoteId!, d]));
  const known = new Set(server.map((q) => q.id));
  const onlyHere = locals
    .filter((d) => (!d.quoteId || !known.has(d.quoteId)) && (d.dirty || d.state !== "SYNCHRONISE"))
    .sort((a, b) => b.editedAtLocal - a.editedAtLocal)
    .map((draft): QuoteRow => ({ kind: "local", draft }));
  return [...onlyHere, ...server.map((quote): QuoteRow => ({ kind: "server", quote, local: byQuote.get(quote.id) ?? null }))];
}
