import type { QuoteDraftInput, QuoteListItemDto } from "@timbak/shared";
import { describe, expect, it } from "vitest";
import { keepAsNewDraft, localDraftNotice, mergeQuoteList, saveLocalDraft } from "./drafts.js";
import { createMemoryOfflineStore } from "./memory-store.js";
import { openScope } from "./scopes.js";
import { OfflineFull, type LocalDraft } from "./store.js";
import { mergeServerReply } from "./sync.js";

/* T3.2 (ADR-039, § 6) — brouillons de devis gardés sur l'appareil. */
const input = (site: string | null = null): QuoteDraftInput => ({ clientId: null, site, note: null, validityDays: 30, depositBp: null, lines: [] });
const scope = () => openScope(createMemoryOfflineStore(), "u1", "o1");

describe("saveLocalDraft", () => {
  it("le 51e brouillon pas encore envoyé est refusé", async () => {
    const s = await scope();
    for (let i = 0; i < 50; i++) await saveLocalDraft(s, { localDraftId: `d${i}`, quoteId: null, input: input(), baseEditedAt: null }, 1_000);
    await expect(saveLocalDraft(s, { localDraftId: "trop", quoteId: null, input: input(), baseEditedAt: null }, 1_000)).rejects.toBeInstanceOf(OfflineFull);
  });

  it("garde le devis et la version du serveur déjà connus ; heure toujours croissante ; à envoyer", async () => {
    const s = await scope();
    await s.drafts.put({ localDraftId: "d", quoteId: "q1", input: input(), editedAtLocal: 5_000, baseEditedAt: "2026-12-15T10:00:00.000Z", dirty: false, state: "SYNCHRONISE", problem: null, copyOf: null, attempts: 3, nextTryAt: 99 });
    const d = await saveLocalDraft(s, { localDraftId: "d", quoteId: null, input: input("Chez Payet"), baseEditedAt: null }, 4_000);
    expect(d).toMatchObject({ quoteId: "q1", baseEditedAt: "2026-12-15T10:00:00.000Z", dirty: true, state: "A_SYNCHRONISER", attempts: 0, nextTryAt: 0, input: input("Chez Payet") });
    expect(d.editedAtLocal).toBeGreaterThan(5_000);
  });

  it("un brouillon abandonné ne repart pas seul ; « le garder comme nouveau brouillon » en fait un neuf", async () => {
    const s = await scope();
    await s.drafts.put({ localDraftId: "d", quoteId: null, input: input(), editedAtLocal: 1, baseEditedAt: null, dirty: true, state: "PAS_ENREGISTRE", problem: "BROUILLON_ABANDONNE", copyOf: null, attempts: 0, nextTryAt: 0 });
    expect(await saveLocalDraft(s, { localDraftId: "d", quoteId: null, input: input("x"), baseEditedAt: null }, 2)).toMatchObject({ state: "PAS_ENREGISTRE", problem: "BROUILLON_ABANDONNE" });
    const fresh = await keepAsNewDraft(s, "d", 3);
    expect(fresh).toMatchObject({ quoteId: null, state: "A_SYNCHRONISER", problem: null, input: input("x") });
    expect(fresh.localDraftId).not.toBe("d");
    expect(await s.drafts.get("d")).toBeNull();
  });
});

describe("réponse du serveur", () => {
  const d = (o: Partial<LocalDraft>): LocalDraft => ({ localDraftId: "d", quoteId: null, input: input(), editedAtLocal: 100, baseEditedAt: null, dirty: true, state: "A_SYNCHRONISER", problem: null, copyOf: null, attempts: 0, nextTryAt: 0, ...o });
  it("frappe pendant l'envoi conservée ; sans frappe → synchronisé avec la version du serveur", () => {
    const sent = d({ input: input("v1"), editedAtLocal: 100 });
    expect(mergeServerReply(d({ input: input("v2"), editedAtLocal: 200 }), sent, { id: "q1", editedAt: "E" })).toMatchObject({ input: input("v2"), dirty: true, baseEditedAt: "E", quoteId: "q1" });
    expect(mergeServerReply(sent, sent, { id: "q1", editedAt: "E" })).toMatchObject({ dirty: false, state: "SYNCHRONISE", baseEditedAt: "E" });
  });
});

describe("liste « Mes devis »", () => {
  const server = (id: string): QuoteListItemDto => ({ id, number: null, status: "BROUILLON", displayState: "BROUILLON", clientName: null, totalTtcCents: 0, updatedAt: "x", signedAt: null, validUntil: null });
  const local = (localDraftId: string, quoteId: string | null, o: Partial<LocalDraft> = {}): LocalDraft => ({ localDraftId, quoteId, input: input(), editedAtLocal: 1, baseEditedAt: null, dirty: true, state: "A_SYNCHRONISER", problem: null, copyOf: null, attempts: 0, nextTryAt: 0, ...o });
  it("sans doublon : un brouillon local déjà envoyé se range sous son devis ; les autres en tête", () => {
    const rows = mergeQuoteList([server("q1"), server("q2")], [local("a", "q1"), local("b", null, { editedAtLocal: 5 }), local("c", "q9", { dirty: false, state: "SYNCHRONISE" })]);
    expect(rows.map((r) => (r.kind === "local" ? `local:${r.draft.localDraftId}` : `server:${r.quote.id}:${r.local?.localDraftId ?? "-"}`))).toEqual(["local:b", "server:q1:a", "server:q2:-"]);
  });
  it("mentions ambre", () => {
    expect(localDraftNotice(local("a", null, { copyOf: "q1", problem: "VERSION_PLUS_RECENTE" }))).toBe("Copie faite hors ligne — une version plus récente existait");
    expect(localDraftNotice(local("a", null, { copyOf: "q1", problem: "PAS_UN_BROUILLON" }))).toBe("Ce devis a été signé entre-temps : vos changements sont dans cette copie");
    expect(localDraftNotice(local("a", null, { state: "PAS_ENREGISTRE", problem: "BROUILLON_ABANDONNE" }))).toBe("Pas enregistré — ce brouillon avait été abandonné");
    expect(localDraftNotice(local("a", null))).toBe("Enregistré sur l'appareil — sera envoyé au retour du réseau");
    expect(localDraftNotice(local("a", "q1", { dirty: false, state: "SYNCHRONISE" }))).toBeNull();
  });
});
