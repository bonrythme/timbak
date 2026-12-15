import { describe, expect, it } from "vitest";
import { deviceDay, earlierLabel, notSentLabel, pendingLabel, sentLabel } from "./terrain-label.js";

describe("textes du Mode Terrain", () => {
  it("envoyé aujourd'hui : photo à l'heure de prise, vocal avec sa durée", () => {
    expect(sentLabel({ kind: "PHOTO", capturedAt: new Date(2026, 11, 15, 10, 42).toISOString(), durationMs: null })).toBe("Photo 10:42");
    // T3.2 : durée puis heure de prise (retouche de T3.1).
    expect(sentLabel({ kind: "VOCAL", capturedAt: new Date(2026, 11, 15, 6, 29).toISOString(), durationMs: 2_000 })).toBe("Vocal 0:02 · 06:29");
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
  it("jour du téléphone", () => {
    expect(deviceDay(new Date(2026, 11, 15, 23, 59).toISOString())).toBe("2026-12-15");
  });
});
