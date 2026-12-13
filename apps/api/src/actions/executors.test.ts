import { describe, expect, it } from "vitest";
import { createFakeSender } from "../providers/email.js";
import { executeAction } from "./executors.js";

const payload = { to: "client@exemple.invalid", subject: "Votre devis", text: "Bonjour" };
const context = { fromName: "Menuiserie Payet", replyTo: "paul@exemple.fr" };

describe("registre d'exécuteurs", () => {
  it("EMAIL : envoie le contenu validé, une fois", async () => {
    const email = createFakeSender();
    expect(await executeAction("EMAIL", payload, { email }, context)).toEqual({ ok: true });
    expect(email.sentEmails).toEqual([{ ...payload, ...context }]);
  });
  it("contenu devenu invalide → ERREUR, rien n'est envoyé", async () => {
    const email = createFakeSender();
    expect(await executeAction("EMAIL", { to: "x" }, { email }, context)).toEqual({ ok: false, outcome: "ERREUR" });
    expect(email.sentEmails).toHaveLength(0);
  });
  it("type inconnu → ERREUR", async () => {
    const email = createFakeSender();
    expect(await executeAction("INCONNU" as never, payload, { email }, context)).toEqual({ ok: false, outcome: "ERREUR" });
  });
  it("refus du service d'envoi → REFUSE remonté tel quel", async () => {
    const email = { ...createFakeSender(), sendEmail: async () => ({ ok: false as const, outcome: "REFUSE" as const }) };
    expect(await executeAction("EMAIL", payload, { email }, context)).toEqual({ ok: false, outcome: "REFUSE" });
  });
});
