import type { ReportsOverviewDto } from "@timbak/shared";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_WORDS } from "./outgoing-label.js";
import { homeReportCard, longDate, periodStatusText, periodTitle, REFUSED_REPORT_TEXT, reportsHeadline, reviewText, VAT_PERIOD_OPTIONS } from "./report-label.js";

const base: ReportsOverviewDto = { state: "A_JOUR", blockedBy: null, startsOn: "2027-09-01", periods: [], toReview: [], refusedReports: [] };
const period = (o: Partial<ReportsOverviewDto["periods"][number]> = {}): ReportsOverviewDto["periods"][number] => ({
  start: "2027-11-01",
  end: "2027-12-31",
  salesCents: 124_000,
  paymentsCents: 86_000,
  status: "EN_COURS",
  sendWindow: { from: "2028-01-25", to: "2028-01-31" },
  transmittedOn: null,
  ...o,
});

describe("libellés de « Mes déclarations » (T2.4 étape 3c)", () => {
  it("ligne d'état", () => {
    expect(reportsHeadline(base)).toEqual({ text: "Tout est à jour", tone: "ok" });
    expect(reportsHeadline({ ...base, state: "AVANT_DEPART" })).toEqual({ text: "Les déclarations commencent le 1er septembre 2027. Rien à faire.", tone: "muted" });
    expect(reportsHeadline({ ...base, state: "AVANT_DEPART", startsOn: "2027-10-12" }).text).toBe("Les déclarations commencent le 12 octobre 2027. Rien à faire.");
    expect(reportsHeadline({ ...base, state: "TERRITOIRE" })).toEqual({ text: "Votre territoire n'est pas concerné pour vos opérations locales", tone: "muted" });
    expect(reportsHeadline({ ...base, state: "RYTHME_TVA" })).toEqual({ text: "Précisez votre rythme de TVA", tone: "pending" });
    expect(reportsHeadline({ ...base, state: "NON_BRANCHE" }).tone).toBe("pending");
    expect(reportsHeadline({ ...base, state: "BLOQUE", blockedBy: "REFUS_PLATEFORME", refusedReports: [{ id: "x" }] })).toEqual({ text: "Une déclaration n'est pas partie", tone: "blocked" });
    expect(reportsHeadline({ ...base, state: "BLOQUE", blockedBy: "REFUS_ADMINISTRATION" })).toEqual({
      text: "Une déclaration a été refusée par l'administration : nous nous en occupons",
      tone: "blocked",
    });
    // Revue I3 : rien à réessayer, Timbak s'en charge.
    expect(reportsHeadline({ ...base, state: "BLOQUE", blockedBy: "EN_RETARD" })).toEqual({ text: "Une déclaration est en retard : nous nous en occupons", tone: "blocked" });
  });

  it("périodes : titre, fenêtre d'envoi, transmission", () => {
    expect(periodTitle(period())).toBe("Novembre – décembre 2027");
    expect(periodTitle(period({ start: "2027-09-01", end: "2027-09-30" }))).toBe("Septembre 2027");
    expect(periodTitle(period({ start: "2027-09-12", end: "2027-10-31" }))).toBe("Septembre – octobre 2027");
    expect(periodStatusText(period())).toEqual({ text: "Partira entre le 25/01 et le 31/01", tone: "muted" });
    expect(periodStatusText(period({ status: "TRANSMISE", sendWindow: null, transmittedOn: "2027-11-27" }))).toEqual({ text: "Transmise le 27/11", tone: "ok" });
    expect(periodStatusText(period({ status: "REFUSEE_ADMINISTRATION", sendWindow: null }))).toEqual({ text: "Refusée par l'administration : nous nous en occupons", tone: "blocked" });
  });

  it("à regarder", () => {
    expect(reviewText("ETRANGER")).toBe("Client à l'étranger : à déclarer à part pour l'instant.");
    expect(reviewText("TYPE_A_PRECISER")).toBe("Précisez si ce client est un particulier");
    expect(reviewText("CODE_POSTAL_A_COMPLETER")).toBe("Ajoutez le code postal de ce client");
    expect(reviewText("PROFESSIONNEL")).toBe("Professionnel : elle passe par la plateforme, pas par la déclaration.");
    expect(reviewText("MONTANTS_A_VERIFIER")).toBe("Montants à vérifier : nous nous en occupons");
  });

  it("carte d'accueil seulement pour le rythme de TVA ou un blocage", () => {
    expect(homeReportCard(base)).toBeNull();
    expect(homeReportCard({ ...base, state: "AVANT_DEPART" })).toBeNull();
    expect(homeReportCard({ ...base, state: "RYTHME_TVA" })).toEqual({ title: "Précisez votre rythme de TVA", text: "Vos déclarations attendent cette réponse.", button: "Préciser" });
    expect(homeReportCard({ ...base, state: "BLOQUE", blockedBy: "REFUS_PLATEFORME" })).toEqual({ title: "Une déclaration n'est pas partie", text: "Regardez ce qui bloque et réessayez.", button: "Voir" });
    // Revue I6 : sans bouton [Réessayer], la carte ne le promet pas.
    expect(homeReportCard({ ...base, state: "BLOQUE", blockedBy: "REFUS_ADMINISTRATION" })).toEqual({
      title: "Une déclaration a été refusée par l'administration",
      text: "Nous nous en occupons. Rien à faire de votre côté.",
      button: "Voir",
    });
    expect(homeReportCard({ ...base, state: "BLOQUE", blockedBy: "EN_RETARD" })).toEqual({ title: "Une déclaration est en retard", text: "Nous nous en occupons. Rien à faire de votre côté.", button: "Voir" });
  });

  it("envoi refusé par la plateforme : une phrase simple, jamais sa réponse brute (revue I7)", () => {
    expect(REFUSED_REPORT_TEXT).toBe("La plateforme n'a pas accepté cet envoi. Réessayez ; si cela recommence, nous regardons.");
  });

  it("dates longues", () => {
    expect(longDate("2027-09-01")).toBe("1er septembre 2027");
    expect(longDate("2028-02-29")).toBe("29 février 2028");
  });

  it("aucun mot technique ni interdit", () => {
    for (const w of ["e-reporting", "B2C", "flux", "PPF"]) expect(FORBIDDEN_WORDS).toContain(w);
    const all = [
      ...(["A_JOUR", "AVANT_DEPART", "TERRITOIRE", "RYTHME_TVA", "NON_BRANCHE", "BLOQUE"] as const).map((s) => reportsHeadline({ ...base, state: s }).text),
      ...(["ETRANGER", "PROFESSIONNEL", "TYPE_A_PRECISER", "CODE_POSTAL_A_COMPLETER", "MONTANTS_A_VERIFIER"] as const).map(reviewText),
      ...(["REFUS_PLATEFORME", "REFUS_ADMINISTRATION", "EN_RETARD"] as const).flatMap((b) => [reportsHeadline({ ...base, state: "BLOQUE", blockedBy: b }).text, homeReportCard({ ...base, state: "BLOQUE", blockedBy: b })!.text]),
      REFUSED_REPORT_TEXT,
      periodStatusText(period()).text,
      ...VAT_PERIOD_OPTIONS.map((o) => o.label),
      homeReportCard({ ...base, state: "BLOQUE" })!.text,
    ].join(" ");
    for (const w of FORBIDDEN_WORDS) expect(all.toLowerCase()).not.toContain(w.toLowerCase());
  });
});
