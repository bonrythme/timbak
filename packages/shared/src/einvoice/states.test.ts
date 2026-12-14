import { describe, expect, it } from "vitest";
import { activationDecision, activationSiren, REFUSAL_REASONS, refusalCode, statusCodeFor, stateFromEvents, statusAllowed } from "./index.js";

describe("stateFromEvents", () => {
  it.each([
    [[], false, "A_REGARDER"],
    [[], true, "ANCIENNE"],
    [["fr:202", "fr:205"], false, "VALIDEE"],
    [["fr:205", "fr:211"], false, "PAYEE"],
    [["fr:212"], true, "PAYEE"],
    [["fr:205", "fr:210"], false, "REFUSEE"],
    [["fr:211", "fr:210"], false, "REFUSEE"],
    [["api:received", "fr:203"], false, "A_REGARDER"],
  ] as const)("%j (avant activation : %s) → %s", (codes, before, state) => {
    expect(stateFromEvents([...codes], before)).toBe(state);
  });
});

describe("statuts envoyés", () => {
  it("correspondance des gestes", () => {
    expect([statusCodeFor("VALIDEE"), statusCodeFor("PAYEE"), statusCodeFor("REFUSEE")]).toEqual(["fr:205", "fr:211", "fr:210"]);
  });

  it("motifs de refus : 4 motifs simples, codes de la liste officielle des refus", () => {
    expect(Object.keys(REFUSAL_REASONS)).toEqual(["MONTANT_FAUX", "TVA_FAUSSE", "DEJA_RECUE", "PAS_COMMANDE"]);
    expect([refusalCode("MONTANT_FAUX"), refusalCode("TVA_FAUSSE"), refusalCode("DEJA_RECUE"), refusalCode("PAS_COMMANDE")]).toEqual([
      "MONTANTTOTAL_ERR",
      "TX_TVA_ERR",
      "DOUBLE_FACT",
      "TRANSAC_INC",
    ]);
  });

  it.each([
    ["A_REGARDER", "VALIDEE", true],
    ["A_REGARDER", "REFUSEE", true],
    ["A_REGARDER", "PAYEE", true],
    ["ANCIENNE", "PAYEE", true],
    ["VALIDEE", "PAYEE", true],
    ["VALIDEE", "REFUSEE", false],
    ["VALIDEE", "VALIDEE", false],
    ["PAYEE", "REFUSEE", false],
    ["PAYEE", "PAYEE", false],
    ["REFUSEE", "VALIDEE", false],
  ] as const)("%s puis %s : %s", (from, kind, ok) => {
    expect(statusAllowed(from, kind)).toBe(ok);
  });
});

describe("activation", () => {
  it("SIREN depuis l'annuaire ou depuis un SIRET saisi valide", () => {
    expect(activationSiren({ origin: "SIRENE", siret: "73282932000074" })).toEqual({ ok: true, siren: "732829320" });
    expect(activationSiren({ origin: "MANUAL", siret: "73282932000074" })).toEqual({ ok: true, siren: "732829320" });
    expect(activationSiren({ origin: "MANUAL", siret: "73282932000075" })).toEqual({ ok: false, reason: "SIRET_INVALIDE" });
    expect(activationSiren({ origin: "MANUAL", siret: null })).toEqual({ ok: false, reason: "SIRET_MANQUANT" });
    expect(activationSiren({ origin: null, siret: null })).toEqual({ ok: false, reason: "SIRET_MANQUANT" });
  });

  const ok = { sirenOk: true, emailConfirmed: true, sirenTaken: false, hasLiveConnection: false, ownLiveLink: false, linksToday: 0, globalToday: 0, globalCap: 20 };
  it.each([
    [{}, { ok: true }],
    [{ sirenOk: false }, { ok: false, reason: "SIRET_A_COMPLETER" }],
    [{ emailConfirmed: false }, { ok: false, reason: "EMAIL_A_CONFIRMER" }],
    [{ hasLiveConnection: true }, { ok: false, reason: "DEJA_ACTIVE" }],
    [{ sirenTaken: true }, { ok: false, reason: "DEJA_ACTIVE_AILLEURS" }],
    [{ ownLiveLink: true }, { ok: false, reason: "ACTIVATION_EN_COURS" }],
    [{ linksToday: 2 }, { ok: true }],
    [{ linksToday: 3 }, { ok: false, reason: "TROP_D_ESSAIS" }],
    [{ globalToday: 19 }, { ok: true }],
    [{ globalToday: 20 }, { ok: false, reason: "PLAFOND_DU_JOUR" }],
  ] as const)("%j → %j", (patch, expected) => {
    expect(activationDecision({ ...ok, ...patch })).toEqual(expected);
  });
});

describe("statusRequestBodySchema", () => {
  it("refus : motif obligatoire, note facultative sans caractère de contrôle ; paiement : date obligatoire", async () => {
    const { statusRequestBodySchema } = await import("./schemas.js");
    expect(statusRequestBodySchema.safeParse({ kind: "REFUSEE" }).success).toBe(false);
    expect(statusRequestBodySchema.safeParse({ kind: "REFUSEE", reason: "AUTRE" }).success).toBe(false);
    expect(statusRequestBodySchema.safeParse({ kind: "REFUSEE", reason: "MONTANT_FAUX", note: "Prix du devis : 1 200 €" }).success).toBe(true);
    expect(statusRequestBodySchema.safeParse({ kind: "REFUSEE", reason: "MONTANT_FAUX", note: "a\u0007" }).success).toBe(false);
    expect(statusRequestBodySchema.safeParse({ kind: "PAYEE" }).success).toBe(false);
    expect(statusRequestBodySchema.safeParse({ kind: "PAYEE", paidOn: "2026-12-14" }).success).toBe(true);
    expect(statusRequestBodySchema.safeParse({ kind: "VALIDEE", note: "x" }).success).toBe(false);
  });
});
