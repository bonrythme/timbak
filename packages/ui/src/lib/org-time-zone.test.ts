import { describe, expect, it } from "vitest";
import { orgTimeZoneOf } from "./org-time-zone.js";

describe("fuseau de l'entreprise pour les écrans (T4.3 1c)", () => {
  it("celui que donne /me", () => {
    expect(orgTimeZoneOf({ organization: { name: "A", tradePack: null, timeZone: "Indian/Reunion" } })).toBe("Indian/Reunion");
  });
  it("Paris sans connexion, ou pour une réponse /me gardée en cache avant cette version (sans fuseau)", () => {
    expect(orgTimeZoneOf(null)).toBe("Europe/Paris");
    expect(orgTimeZoneOf({ organization: { name: "A", tradePack: null } } as never)).toBe("Europe/Paris");
    expect(orgTimeZoneOf({ organization: { name: "A", tradePack: null, timeZone: "" } })).toBe("Europe/Paris");
  });
});
