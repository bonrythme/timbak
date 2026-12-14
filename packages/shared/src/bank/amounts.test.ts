import { describe, expect, it } from "vitest";
import { decodeBankFile, parseAmount, parseBankDate } from "./amounts.js";

describe("montants recopiés d'un relevé", () => {
  it.each([
    ["450,00", 45_000],
    ["-612,00", -61_200],
    ["1 200,00", 120_000],
    ["1 234,56 €", 123_456],
    ["1 234,56", 123_456],
    ["-1234.56", -123_456],
    ["1.234,56", 123_456],
    ["1,234.56", 123_456],
    ["+12,5", 1_250],
    ["12", 1_200],
    ["12,30-", -1_230],
    ["(12,30)", -1_230],
    ["- 12,30 EUR", -1_230],
    ["0,07", 7],
  ])("%s → %i centimes", (text, cents) => expect(parseAmount(text)).toBe(cents));

  it.each(["", "abc", "12,345", "1,2,3", "12.3.4", "--5", "€"])("illisible : %s", (text) => expect(parseAmount(text)).toBeNull());
});

describe("dates recopiées d'un relevé", () => {
  it.each([
    ["14/11/2026", "2026-11-14"],
    ["14-11-2026", "2026-11-14"],
    ["14.11.2026", "2026-11-14"],
    ["14/11/26", "2026-11-14"],
    ["2026-11-14", "2026-11-14"],
    ["20261114", "2026-11-14"],
    ["20261112103000[+1:CET]", "2026-11-12"],
    ["2026-11-14T10:00:00Z", "2026-11-14"],
  ])("%s → %s", (text, iso) => expect(parseBankDate(text)).toBe(iso));

  it.each(["31/02/2026", "2026-13-01", "hier", "", "14/11"])("illisible : %s", (text) => expect(parseBankDate(text)).toBeNull());
});

describe("encodage du fichier", () => {
  it("UTF-8 (avec ou sans BOM) et Windows-1252", () => {
    expect(decodeBankFile(new TextEncoder().encode("﻿Débit"))).toBe("Débit");
    expect(decodeBankFile(Uint8Array.from([0x44, 0xe9, 0x62, 0x69, 0x74, 0x20, 0x80]))).toBe("Débit €");
  });
});
