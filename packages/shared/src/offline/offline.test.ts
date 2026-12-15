import { describe, expect, it } from "vitest";
import { capturedAtProblem, validateCapturedAt } from "../missions/media.js";
import { LOCK_DAYS, MAX_ATTEMPTS, MAX_LOCAL_DRAFTS, MAX_OUTBOX, classifyFailure, clockOffsetMs, correctedIso, quoteSyncInputSchema, retryDelayMs } from "./index.js";

describe("classifyFailure (T3.2)", () => {
  it.each([
    [0, "REESSAYER"],
    [408, "REESSAYER"],
    [500, "REESSAYER"],
    [502, "REESSAYER"],
    [503, "REESSAYER"],
    [504, "REESSAYER"],
    [429, "PAUSE"],
    [400, "DEFINITIF"],
    [403, "DEFINITIF"],
    [404, "DEFINITIF"],
    [409, "DEFINITIF"],
    [410, "DEFINITIF"],
    [413, "DEFINITIF"],
    [415, "DEFINITIF"],
    [422, "DEFINITIF"],
    [401, "SESSION"],
  ] as const)("%i → %s", (status, kind) => {
    expect(classifyFailure(status)).toBe(kind);
  });
  it("un statut inconnu est réessayé (jamais perdu en silence)", () => {
    expect(classifyFailure(418)).toBe("REESSAYER");
    expect(classifyFailure(599)).toBe("REESSAYER");
  });
});

describe("délais et plafonds", () => {
  it("30 s doublé, plafonné à 5 min", () => {
    expect(retryDelayMs(1)).toBe(30_000);
    expect(retryDelayMs(2)).toBe(60_000);
    expect(retryDelayMs(5)).toBe(300_000);
    expect(retryDelayMs(30)).toBe(300_000);
  });
  it("plafonds", () => {
    expect([MAX_ATTEMPTS, MAX_OUTBOX, MAX_LOCAL_DRAFTS, LOCK_DAYS]).toEqual([20, 100, 50, 7]);
  });
});

describe("horloge", () => {
  it("écart = heure du serveur − heure locale de réception", () => {
    expect(clockOffsetMs("2026-12-15T09:00:00.000Z", Date.parse("2026-12-15T10:00:00Z"))).toBe(-3_600_000);
  });
  it("heure corrigée", () => {
    expect(correctedIso(Date.parse("2026-12-15T10:00:00Z"), -3_600_000)).toBe("2026-12-15T09:00:00.000Z");
  });
  it("écart inconnu → heure locale", () => {
    expect(correctedIso(Date.parse("2026-12-15T10:00:00Z"), null)).toBe("2026-12-15T10:00:00.000Z");
  });
});

describe("capturedAtProblem", () => {
  const now = new Date("2026-12-15T10:00:00.000Z");
  const off = (ms: number) => new Date(now.getTime() + ms).toISOString();
  it("bornes", () => {
    expect(capturedAtProblem(off(-7 * 86_400_000), now)).toBeNull();
    expect(capturedAtProblem(off(-7 * 86_400_000 - 1), now)).toBe("TROP_ANCIENNE");
    expect(capturedAtProblem(off(10 * 60_000), now)).toBeNull();
    expect(capturedAtProblem(off(10 * 60_000 + 1), now)).toBe("HEURE_FUTURE");
    expect(capturedAtProblem("hier", now)).toBe("INVALIDE");
  });
  it("validateCapturedAt garde son contrat", () => {
    expect(validateCapturedAt(off(0), now)).toBe(true);
    expect(validateCapturedAt(off(10 * 60_000 + 1), now)).toBe(false);
  });
});

describe("quoteSyncInputSchema", () => {
  const ok = {
    clientId: null,
    site: null,
    note: null,
    validityDays: 30,
    depositBp: null,
    lines: [],
    localDraftId: "7b0b4c0e-3c1a-4d43-9a43-0c7f0e2b9b11",
    editedAt: "2026-12-15T10:00:00.000Z",
    baseEditedAt: null,
  };
  it("accepte un brouillon d'appareil", () => {
    expect(quoteSyncInputSchema.safeParse(ok).success).toBe(true);
  });
  it("refuse une clé inconnue", () => {
    expect(quoteSyncInputSchema.safeParse({ ...ok, signe: true }).success).toBe(false);
  });
  it("refuse un identifiant local qui n'est pas un uuid", () => {
    expect(quoteSyncInputSchema.safeParse({ ...ok, localDraftId: "abc" }).success).toBe(false);
  });
});
