import { describe, expect, it } from "vitest";
import { meAdminSchema, meFieldSchema } from "./schemas.js";

const fullData = {
  role: "ADMIN" as const,
  user: { id: "8b1c7d1e-3a0e-4c5f-9d7a-2f0d2a6c1b11", displayName: "Paul", email: "paul@exemple.fr", status: "ACTIVE" },
  organization: { id: "0b1c7d1e-3a0e-4c5f-9d7a-2f0d2a6c1b22", name: "Menuiserie Paul", secret: "x" },
  serverTime: "2026-12-15T10:00:00.000Z",
};

describe("réponses de GET /me", () => {
  it("le dirigeant reçoit son email et l'identifiant de l'entreprise", () => {
    expect(meAdminSchema.parse(fullData)).toEqual({
      role: "ADMIN",
      user: { id: fullData.user.id, displayName: "Paul", email: "paul@exemple.fr" },
      organization: { id: fullData.organization.id, name: "Menuiserie Paul", tradePack: null, timeZone: "Europe/Paris" },
      serverTime: "2026-12-15T10:00:00.000Z",
    });
  });

  it("le salarié ne reçoit ni email, ni identifiant d'entreprise, ni aucun champ en trop", () => {
    const out = meFieldSchema.parse({ ...fullData, role: "FIELD" });
    expect(out).toEqual({ role: "FIELD", user: { id: fullData.user.id, displayName: "Paul" }, organization: { name: "Menuiserie Paul", tradePack: null, timeZone: "Europe/Paris" }, serverTime: "2026-12-15T10:00:00.000Z" });
    expect(JSON.stringify(out)).not.toContain("paul@exemple.fr");
    expect(JSON.stringify(out)).not.toContain(fullData.organization.id);
  });

  it("le métier choisi passe pour les deux rôles (libellé des missions, T3.1)", () => {
    const org = { ...fullData.organization, tradePack: "CHANTIER" };
    expect(meFieldSchema.parse({ ...fullData, role: "FIELD", organization: org }).organization).toEqual({ name: "Menuiserie Paul", tradePack: "CHANTIER", timeZone: "Europe/Paris" });
    expect(meAdminSchema.parse({ ...fullData, organization: org }).organization.tradePack).toBe("CHANTIER");
  });

  it("le fuseau de l'entreprise passe pour les deux rôles ; le territoire lui-même jamais pour le salarié (T4.3 1c)", () => {
    const org = { ...fullData.organization, timeZone: "Indian/Reunion", territory: "REUNION" };
    const field = meFieldSchema.parse({ ...fullData, role: "FIELD", organization: org });
    expect(field.organization.timeZone).toBe("Indian/Reunion");
    expect(JSON.stringify(field)).not.toContain("REUNION");
    expect(meAdminSchema.parse({ ...fullData, organization: org }).organization.timeZone).toBe("Indian/Reunion");
  });
});
