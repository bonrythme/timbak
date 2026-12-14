import { describe, expect, it } from "vitest";
import { clock } from "./use-recorder.js";

describe("clock", () => {
  it("minutes:secondes", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(75)).toBe("1:15");
    expect(clock(300)).toBe("5:00");
  });
});
