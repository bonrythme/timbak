import { describe, expect, it } from "vitest";
import { formatCents, formatQtyNumber } from "./format.js";

describe("format", () => {
  it("centimes", () => {
    expect(formatCents(55_661)).toBe("556,61 €");
    expect(formatCents(123_456_78)).toBe("123 456,78 €");
    expect(formatCents(5)).toBe("0,05 €");
  });
  it("quantités", () => {
    expect(formatQtyNumber(2_500)).toBe("2,5");
    expect(formatQtyNumber(1_000_000)).toBe("1 000");
    expect(formatQtyNumber(1)).toBe("0,001");
  });
});
