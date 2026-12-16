import { describe, expect, it } from "vitest";
import { earlierLabel, oldestPendingOver24h, orgDay, STALE_PENDING_TEXT, notSentLabel, pendingLabel, sentLabel } from "./terrain-label.js";

describe("textes du Mode Terrain", () => {
  it("envoyé aujourd'hui : photo à l'heure de prise, vocal avec sa durée", () => {
    expect(sentLabel({ kind: "PHOTO", capturedAt: "2026-12-15T09:42:00Z", durationMs: null }, "Europe/Paris")).toBe("Photo 10:42");
    // T3.2 : durée puis heure de prise (retouche de T3.1).
    expect(sentLabel({ kind: "VOCAL", capturedAt: "2026-12-15T05:29:00Z", durationMs: 2_000 }, "Europe/Paris")).toBe("Vocal 0:02 · 06:29");
    // T4.3 1c : au fuseau de l'entreprise, pas du téléphone.
    expect(sentLabel({ kind: "PHOTO", capturedAt: "2026-12-15T09:00:00Z", durationMs: null }, "Indian/Reunion")).toBe("Photo 13:00");
  });
  it("jours d'avant en résumé, accordé ; rien si aucun", () => {
    expect(earlierLabel({ photos: 12, vocals: 3 })).toBe("12 photos et 3 vocaux envoyés avant");
    expect(earlierLabel({ photos: 1, vocals: 0 })).toBe("1 photo envoyée avant");
    expect(earlierLabel({ photos: 0, vocals: 1 })).toBe("1 vocal envoyé avant");
    expect(earlierLabel({ photos: 0, vocals: 0 })).toBeNull();
  });
  it("file d'envoi (T3.2) : en attente, pas envoyé", () => {
    expect(pendingLabel(0)).toBeNull();
    expect(pendingLabel(2)).toBe("En attente de réseau (2)");
    expect(notSentLabel("FERMEE", "Ce chantier n'est plus ouvert.")).toBe("Pas envoyé — ce chantier n'est plus ouvert");
    expect(notSentLabel("INTROUVABLE", "Cette intervention n'est plus ouverte.")).toBe("Pas envoyé — cette intervention n'est plus ouverte");
    expect(notSentLabel("TROP_ANCIENNE")).toBe("Pas envoyé — trop ancienne pour être envoyée");
    expect(notSentLabel("CONFLIT")).toBe("Pas envoyé — déjà reçu avec un autre contenu");
    expect(notSentLabel("TOUJOURS_PAS_PARTI")).toBe("Toujours pas parti : prévenez votre responsable");
    expect(notSentLabel("TROP_GROS")).toBe("Pas envoyé — ce fichier n'a pas pu être envoyé");
  });
  it("jour au fuseau de l'entreprise (T4.3 1c)", () => {
    // 21 h UTC le 15 : déjà le 16 à La Réunion, encore le 15 à Paris.
    expect(orgDay("2026-12-15T21:00:00Z", "Indian/Reunion")).toBe("2026-12-16");
    expect(orgDay("2026-12-15T21:00:00Z", "Europe/Paris")).toBe("2026-12-15");
  });
  it("avertissement 24 h (T4.3 1c) : seulement pour une prise encore à envoyer, faite il y a plus d'un jour", () => {
    const now = Date.parse("2026-12-16T12:00:00Z");
    const h = 3600_000;
    expect(oldestPendingOver24h([], now)).toBe(false);
    expect(oldestPendingOver24h([{ state: "A_ENVOYER", capturedAtLocal: now - 23 * h }], now)).toBe(false);
    expect(oldestPendingOver24h([{ state: "A_ENVOYER", capturedAtLocal: now - 25 * h }], now)).toBe(true);
    expect(oldestPendingOver24h([{ state: "ENVOI", capturedAtLocal: now - 25 * h }], now)).toBe(true);
    // Déjà partie, refusée ou encore dans les 5 s : pas d'avertissement.
    for (const state of ["ENVOYE", "PAS_ENVOYE", "PROGRAMME"]) expect(oldestPendingOver24h([{ state, capturedAtLocal: now - 48 * h }], now)).toBe(false);
    expect(STALE_PENDING_TEXT).toBe("Des envois attendent depuis plus d'un jour : retrouvez du réseau pour qu'ils partent.");
  });
});
