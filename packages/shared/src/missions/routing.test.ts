import { describe, expect, it } from "vitest";
import { adminMissionSchema, fieldMissionSchema } from "./dto.js";
import {
  isVocalPurgeDue,
  routingContext,
  routingResultSchema,
  spokenBy,
  suggestionCard,
  suggestionFromRouting,
  transcriptLine,
  TRANSCRIBE_RETRY_DELAYS_MS,
  type SuggestionDTO,
} from "./routing.js";

const ok = { intent: "STATUT", summary: "Le chantier est terminé", statusHint: "TERMINEE", incident: false, catalogItemId: null } as const;
const item = "0b9f8f8e-1111-4a4a-8a8a-000000000001";
const archived = "0b9f8f8e-1111-4a4a-8a8a-000000000002";
const catalog = [
  { id: item, archived: false },
  { id: archived, archived: true },
];
const card = (s: Partial<SuggestionDTO>): SuggestionDTO => ({
  id: "0b9f8f8e-1111-4a4a-8a8a-0000000000aa",
  intent: "STATUT",
  summary: "Terminé",
  statusHint: null,
  incident: false,
  catalogItemId: null,
  catalogItemLabel: null,
  state: "PROPOSEE",
  ...s,
});

describe("routeur des remontées (T3.2 étape 2)", () => {
  it("le contexte envoyé au modèle ne contient aucun prix", () => {
    const text = routingContext({
      tradeLabel: "Chantier",
      missionTitle: "Salle de bain Martin",
      steps: ["Dépose", "Pose"],
      catalog: [{ id: item, label: "Sac de colle 25 kg", unit: "u", unitPriceCents: 123456, purchasePriceCents: 98765 } as never],
    });
    expect(text).toContain("Sac de colle 25 kg");
    expect(text).toContain("Salle de bain Martin");
    expect(text).not.toMatch(/123456|98765|1234,56|€/);
  });

  it("une réponse hors format est refusée", () => {
    expect(routingResultSchema.safeParse(ok).success).toBe(true);
    expect(routingResultSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(routingResultSchema.safeParse({ ...ok, intent: "PAIEMENT" }).success).toBe(false);
    expect(routingResultSchema.safeParse({ ...ok, summary: "" }).success).toBe(false);
    expect(routingResultSchema.safeParse({ ...ok, summary: "x".repeat(201) }).success).toBe(false);
  });

  it("AUCUNE ne donne aucune carte", () => {
    expect(suggestionFromRouting({ ...ok, intent: "AUCUNE" }, catalog)).toBeNull();
  });

  it("un article inconnu ou archivé n'est jamais retenu", () => {
    const base = { ...ok, intent: "RESSOURCE" as const, statusHint: null };
    expect(suggestionFromRouting({ ...base, catalogItemId: item }, catalog)?.catalogItemId).toBe(item);
    expect(suggestionFromRouting({ ...base, catalogItemId: archived }, catalog)?.catalogItemId).toBeNull();
    expect(suggestionFromRouting({ ...base, catalogItemId: "0b9f8f8e-1111-4a4a-8a8a-0000000000ff" }, catalog)?.catalogItemId).toBeNull();
  });

  it("indication de statut, incident et article gardés seulement pour leur intention ; résumé nettoyé", () => {
    const s = suggestionFromRouting({ ...ok, intent: "PREUVE", incident: true, catalogItemId: item, summary: "  Pose\u0007 du receveur  " }, catalog);
    expect(s).toEqual({ intent: "PREUVE", summary: "Pose du receveur", statusHint: null, incident: false, catalogItemId: null });
    expect(suggestionFromRouting(ok, catalog)?.statusHint).toBe("TERMINEE");
    expect(suggestionFromRouting({ ...ok, summary: "\u0007 " }, catalog)).toBeNull();
  });

  it("carte Statut : bouton seulement si le changement est possible sur une mission ouverte", () => {
    expect(suggestionCard(card({ statusHint: "TERMINEE" }), { status: "COMMENCEE" }).primary).toBe("MARQUER_TERMINEE");
    expect(suggestionCard(card({ statusHint: "COMMENCEE" }), { status: "A_FAIRE" }).primary).toBe("MARQUER_COMMENCEE");
    expect(suggestionCard(card({ statusHint: "COMMENCEE" }), { status: "COMMENCEE" }).primary).toBe("C_EST_NOTE");
    expect(suggestionCard(card({ statusHint: "TERMINEE" }), { status: "TERMINEE" }).primary).toBe("C_EST_NOTE");
    expect(suggestionCard(card({ statusHint: "COMMENCEE" }), { status: "ANNULEE" }).primary).toBe("C_EST_NOTE");
    expect(suggestionCard(card({ statusHint: null }), { status: "COMMENCEE" }).primary).toBe("C_EST_NOTE");
  });

  it("carte Ressource ambre ; article reconnu → Voir l'article ; Opportunité → Préparer un devis", () => {
    const r = suggestionCard(card({ intent: "RESSOURCE", catalogItemId: item, catalogItemLabel: "Sac de colle 25 kg", summary: "Il manque de la colle" }), { status: "COMMENCEE" });
    expect(r).toEqual({ tone: "ambre", title: "Manque : Sac de colle 25 kg", primary: "VOIR_ARTICLE" });
    expect(suggestionCard(card({ intent: "RESSOURCE", incident: true, summary: "Fuite sur l'arrivée d'eau" }), { status: "COMMENCEE" })).toEqual({
      tone: "ambre",
      title: "Incident : Fuite sur l'arrivée d'eau",
      primary: "C_EST_NOTE",
    });
    expect(suggestionCard(card({ intent: "OPPORTUNITE" }), { status: "TERMINEE" }).primary).toBe("PREPARER_DEVIS");
    expect(suggestionCard(card({ intent: "PREUVE" }), { status: "COMMENCEE" })).toMatchObject({ tone: "neutre", primary: "C_EST_NOTE" });
  });

  it("texte sous un vocal selon son état ; prénom vide → libellé de repli (ajustement 4)", () => {
    expect(transcriptLine({ status: "EN_ATTENTE", text: null, canRetry: false }, false)).toEqual({ kind: "attente", text: "Mise par écrit en cours…" });
    expect(transcriptLine({ status: "FAITE", text: "Bonjour", canRetry: false }, false)).toEqual({ kind: "texte", text: "Bonjour" });
    expect(transcriptLine({ status: "FAITE", text: "   ", canRetry: false }, false)).toEqual({ kind: "vide", text: "Aucune parole détectée. Vous pouvez l'écouter." });
    expect(transcriptLine({ status: "ECHEC", text: null, canRetry: true }, false)).toEqual({
      kind: "echec",
      text: "Impossible de mettre ce vocal par écrit. Vous pouvez toujours l'écouter.",
      retry: true,
    });
    expect(transcriptLine({ status: "ECHEC", text: null, canRetry: false }, true)).toMatchObject({ kind: "echec", retry: false });
    expect(transcriptLine({ status: "FAITE", text: "Bonjour", canRetry: false }, true)).toEqual({ kind: "texte", text: "Bonjour", note: "Vocal effacé (90 jours), texte gardé" });
    expect(transcriptLine(null, false)).toBeNull();
    expect(spokenBy("Karim Payet")).toEqual({ heading: "Ce qu'a dit Karim :", source: "d'après le vocal de Karim" });
    expect(spokenBy("  ")).toEqual({ heading: "Ce qui a été dit :", source: "d'après le vocal" });
  });

  it("aucun mot interdit ni « transcription » dans les textes affichés", () => {
    const shown = [
      transcriptLine({ status: "EN_ATTENTE", text: null, canRetry: false }, false)!.text,
      transcriptLine({ status: "ECHEC", text: null, canRetry: true }, false)!.text,
      transcriptLine({ status: "FAITE", text: "", canRetry: false }, false)!.text,
      spokenBy("").heading,
    ].join(" ");
    expect(shown).not.toMatch(/transcri|OCR|IA |Mistral|Gladia/i);
  });

  it("délais d'attente et purge à 90 jours", () => {
    expect(TRANSCRIBE_RETRY_DELAYS_MS).toEqual([60_000, 300_000, 1_800_000]);
    const t = new Date("2026-09-01T10:00:00Z");
    expect(isVocalPurgeDue(t, new Date(t.getTime() + 89 * 86_400_000))).toBe(false);
    expect(isVocalPurgeDue(t, new Date(t.getTime() + 90 * 86_400_000))).toBe(false);
    expect(isVocalPurgeDue(t, new Date(t.getTime() + 90 * 86_400_000 + 1))).toBe(true);
  });

  it("le dirigeant voit « À regarder » ; le salarié ne reçoit toujours aucun de ces champs", () => {
    expect(Object.keys(adminMissionSchema.shape)).toContain("toReview");
    expect(Object.keys(fieldMissionSchema.shape)).not.toContain("toReview");
    const report = fieldMissionSchema.shape.myReports.element;
    expect(Object.keys(report.shape)).not.toContain("transcript");
    expect(Object.keys(report.shape)).not.toContain("suggestion");
  });
});
