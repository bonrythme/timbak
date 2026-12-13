import { describe, expect, it } from "vitest";
import { formatPairingCode, loginCodeSchema, normalizeEmail, normalizePairingCode, PAIRING_ALPHABET } from "./codes.js";

describe("normalizeEmail", () => {
  it("retire les espaces et passe en minuscules", () => {
    expect(normalizeEmail("  Paul@Exemple.FR ")).toBe("paul@exemple.fr");
  });
});

describe("codes d'accès salarié", () => {
  it("l'alphabet exclut les caractères ambigus", () => {
    expect(PAIRING_ALPHABET).toBe("ABCDEFGHJKMNPQRSTUVWXYZ23456789");
  });
  it("accepte minuscules, espaces et tiret", () => {
    expect(normalizePairingCode("k7qf m2xp")).toBe("K7QFM2XP");
    expect(normalizePairingCode("K7QF-M2XP")).toBe("K7QFM2XP");
  });
  it("refuse un caractère hors alphabet ou une mauvaise longueur", () => {
    expect(normalizePairingCode("K7QF-M2X0")).toBeNull();
    expect(normalizePairingCode("K7QF-M2X")).toBeNull();
    expect(normalizePairingCode("K7QF-M2XPA")).toBeNull();
  });
  it("s'affiche en deux groupes de 4", () => {
    expect(formatPairingCode("K7QFM2XP")).toBe("K7QF-M2XP");
  });
});

describe("code de connexion", () => {
  it("accepte 6 chiffres, espaces retirés", () => {
    expect(loginCodeSchema.safeParse("12 34 56").data).toBe("123456");
  });
  it("refuse 5 chiffres ou des lettres", () => {
    expect(loginCodeSchema.safeParse("12345").success).toBe(false);
    expect(loginCodeSchema.safeParse("12345a").success).toBe(false);
  });
});

describe("textes saisis", () => {
  it("refusent les caractères de contrôle", async () => {
    const { signupRequestSchema, createFieldUserSchema } = await import("./schemas.js");
    expect(signupRequestSchema.safeParse({ organizationName: "Org\u0000X", displayName: "P", email: "a@b.fr" }).success).toBe(false);
    expect(createFieldUserSchema.safeParse({ displayName: "Léa\nX" }).success).toBe(false);
    expect(createFieldUserSchema.safeParse({ displayName: "  Léa  " }).data).toEqual({ displayName: "Léa" });
  });
});
