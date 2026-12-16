import { describe, expect, it } from "vitest";
import { emailPayloadSchema } from "../actions/schemas.js";
import { delayNoticeEmail, delayNoticeSource } from "./notice.js";

describe("message de report (R5)", () => {
  it("texte fixe, sans chiffre ni prix, signé", () => {
    const m = delayNoticeEmail({ clientName: "Mme Payet", pack: "CHANTIER", day: "2026-12-16", companyName: "Carrelage du Sud", senderName: "Paul" });
    expect(m.subject).toBe("Votre chantier du mercredi 16 décembre");
    expect(m.text).toBe(
      "Bonjour Mme Payet,\n\nNous n'avons pas pu terminer votre chantier du mercredi 16 décembre comme prévu. Nous revenons vers vous très vite pour convenir de la suite.\n\nBien cordialement,\nPaul — Carrelage du Sud",
    );
    // Aucun prix : la seule date est celle du chantier.
    expect(m.text).not.toMatch(/€|\d+,\d{2}/);
    expect(m.text.replace("16 décembre", "")).not.toMatch(/\d/);
    expect(emailPayloadSchema.safeParse({ to: "payet@exemple.fr", ...m }).success).toBe(true);
  });
  it("sans nom ni métier", () => {
    const m = delayNoticeEmail({ clientName: null, pack: null, day: "2026-12-16", companyName: "SARL X", senderName: null });
    expect(m.text.startsWith("Bonjour,\n\nNous n'avons pas pu terminer votre mission")).toBe(true);
    expect(m.text.endsWith("Bien cordialement,\nSARL X")).toBe(true);
  });
  it("source tenant dans 40 caractères", () => {
    expect(delayNoticeSource("0b5f0c1e-8a44-4a5e-9d7c-1f6e2a3b4c5d")).toHaveLength(39);
  });
});
