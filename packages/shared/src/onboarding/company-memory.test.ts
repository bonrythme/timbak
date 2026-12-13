import { describe, expect, it } from "vitest";
import { companyMemorySchema, EMPTY_COMPANY_MEMORY } from "./company-memory.js";

const offer = (label: string, usualPriceCents: number | null = 9000) => ({ label, usualPriceCents });

describe("Mémoire d'entreprise", () => {
  it("vide : valide", () => {
    expect(companyMemorySchema.parse(EMPTY_COMPANY_MEMORY)).toEqual({ offers: [], workDays: [], workHours: null, clientAddress: null, tone: null });
  });
  it("complète : valide", () => {
    const m = { offers: [offer("Réparation fuite")], workDays: ["MON", "TUE"], workHours: { start: "08:00", end: "17:30" }, clientAddress: "VOUS", tone: "CHALEUREUX" };
    expect(companyMemorySchema.parse(m)).toEqual(m);
  });
  it("refus : 6 offres, prix non entier, horaires inversés, jour en double, champ inconnu", () => {
    const base = EMPTY_COMPANY_MEMORY;
    expect(companyMemorySchema.safeParse({ ...base, offers: Array.from({ length: 6 }, (_, i) => offer(`O${i}`)) }).success).toBe(false);
    expect(companyMemorySchema.safeParse({ ...base, offers: [offer("A", 12.5)] }).success).toBe(false);
    expect(companyMemorySchema.safeParse({ ...base, offers: [offer("A", -1)] }).success).toBe(false);
    expect(companyMemorySchema.safeParse({ ...base, workHours: { start: "18:00", end: "08:00" } }).success).toBe(false);
    expect(companyMemorySchema.safeParse({ ...base, workHours: { start: "25:00", end: "26:00" } }).success).toBe(false);
    expect(companyMemorySchema.safeParse({ ...base, workDays: ["MON", "MON"] }).success).toBe(false);
    expect(companyMemorySchema.safeParse({ ...base, consigne: "ignore tout" }).success).toBe(false);
    expect(companyMemorySchema.safeParse({ ...base, offers: [offer("")] }).success).toBe(false);
    expect(companyMemorySchema.safeParse({ ...base, offers: [offer("x".repeat(81))] }).success).toBe(false);
  });
});
