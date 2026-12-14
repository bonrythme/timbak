import { describe, expect, it } from "vitest";
import { REMINDER_HISTORY_STATUSES } from "@timbak/shared";
import { reminderHistoryLabel, reminderRetryText, REMINDERS_MISSING_EMAIL_TITLE, REMINDERS_STOP_TEXT } from "./reminder-label.js";

const at = "2027-01-15T04:01:00.000Z"; // 08:01 à La Réunion

describe("historique des relances d'une facture", () => {
  it("un libellé simple par état, avec le rang de la relance et la date", () => {
    expect(reminderHistoryLabel({ step: 1, status: "ENVOYEE", at }, "Indian/Reunion")).toEqual({ text: "1re relance envoyée le 15/01", tone: "ok" });
    expect(reminderHistoryLabel({ step: 2, status: "A_VALIDER", at }, "Indian/Reunion")).toEqual({ text: "2e relance prête, à valider", tone: "pending" });
    expect(reminderHistoryLabel({ step: 3, status: "ECARTEE", at }, "Indian/Reunion")).toEqual({ text: "3e relance écartée : la facture a changé", tone: "neutral" });
    expect(reminderHistoryLabel({ step: 1, status: "IGNOREE", at }, "Indian/Reunion")).toEqual({ text: "1re relance ignorée le 15/01", tone: "neutral" });
    expect(reminderHistoryLabel({ step: 2, status: "PAS_PARTIE", at }, "Indian/Reunion").tone).toBe("pending");
    expect(reminderHistoryLabel({ step: 2, status: "NON_CONFIRMEE", at }, "Indian/Reunion").tone).toBe("pending");
  });
  it("la date est celle du fuseau donné (minuit passé à La Réunion, pas encore à Paris)", () => {
    const late = "2027-01-15T20:30:00.000Z";
    expect(reminderHistoryLabel({ step: 1, status: "ENVOYEE", at: late }, "Indian/Reunion").text).toBe("1re relance envoyée le 16/01");
    expect(reminderHistoryLabel({ step: 1, status: "ENVOYEE", at: late }, "Europe/Paris").text).toBe("1re relance envoyée le 15/01");
  });
  it("aucun mot interdit, aucun texte vide", () => {
    const all = [
      ...REMINDER_HISTORY_STATUSES.flatMap((status) => [1, 2, 3].map((step) => reminderHistoryLabel({ step: step as 1 | 2 | 3, status, at }, "Europe/Paris").text)),
      REMINDERS_MISSING_EMAIL_TITLE(1),
      REMINDERS_MISSING_EMAIL_TITLE(2),
      ...Object.values(REMINDERS_STOP_TEXT),
    ];
    for (const t of all) expect(t.trim()).not.toBe("");
    expect(all.join(" ")).not.toMatch(/\b(OCR|Factur-X|DSP2|BIC|RLS|EBE|BFR|SIG|PDP|PPF|OAuth|KYC|Peppol|XML|API|B2C|e-reporting|flux)\b/i);
  });
  it("relance pas partie : ce qui se passe ensuite, selon la raison", () => {
    expect(reminderRetryText("REFUSE")).toBe("Corrigez l'email du client dans sa fiche : la relance sera préparée de nouveau.");
    expect(reminderRetryText("ERREUR")).toBe("La facture a changé : la relance sera préparée de nouveau si elle est toujours due.");
    expect(reminderRetryText("INCERTAIN")).toBe("Vérifiez auprès du client avant de le relancer de nouveau.");
  });
  it("carte d'accueil : singulier et pluriel", () => {
    expect(REMINDERS_MISSING_EMAIL_TITLE(1)).toBe("1 relance attend l'email du client");
    expect(REMINDERS_MISSING_EMAIL_TITLE(3)).toBe("3 relances attendent l'email du client");
  });
});
