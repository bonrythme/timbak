import { describe, expect, it } from "vitest";
import { formatQuoteNumber } from "./number.js";

describe("formatQuoteNumber", () => {
  it("D-AAAA-NNNN", () => {
    expect(formatQuoteNumber(2026, 1)).toBe("D-2026-0001");
    expect(formatQuoteNumber(2026, 9999)).toBe("D-2026-9999");
    expect(formatQuoteNumber(2026, 10000)).toBe("D-2026-10000");
  });
  it("refuse 0 ou un nombre non entier", () => {
    expect(() => formatQuoteNumber(2026, 0)).toThrow();
    expect(() => formatQuoteNumber(2026, 1.5)).toThrow();
  });
});
