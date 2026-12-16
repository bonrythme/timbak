import { describe, expect, it } from "vitest";
import { dayText, hourText, slotText } from "./slot-text.js";

describe("créneau en mots", () => {
  it("jour, date, heures « 9 h 00 »", () => {
    expect(slotText({ date: "2026-12-17", debut: "08:00", fin: "10:30" })).toBe("jeudi 17 décembre, de 8 h 00 à 10 h 30");
    expect(slotText({ date: "2026-12-21", debut: "08:00", fin: "17:00", jours: 3 })).toBe("3 jours à partir du lundi 21 décembre, 8 h 00");
    expect(dayText("2027-01-01")).toBe("vendredi 1er janvier");
    expect(hourText("14:05")).toBe("14 h 05");
  });
});
