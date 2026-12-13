import { normalizePairingCode } from "@timbak/shared";
import { describe, expect, it } from "vitest";
import { generateLoginCode, generatePairingCode, generateSessionToken, hmacCode, sha256Token } from "./crypto.js";

describe("aléa et empreintes", () => {
  it("les codes de connexion font toujours 6 chiffres", () => {
    for (let i = 0; i < 1000; i++) expect(generateLoginCode()).toMatch(/^\d{6}$/);
  });
  it("les codes d'accès sont valides dans l'alphabet", () => {
    for (let i = 0; i < 200; i++) {
      const c = generatePairingCode();
      expect(normalizePairingCode(c)).toBe(c);
    }
  });
  it("les jetons sont longs et uniques", () => {
    const a = generateSessionToken();
    expect(a).toHaveLength(43);
    expect(a).not.toBe(generateSessionToken());
  });
  it("l'empreinte d'un code dépend du secret", () => {
    expect(hmacCode("s".repeat(32), "123456").equals(hmacCode("s".repeat(32), "123456"))).toBe(true);
    expect(hmacCode("s".repeat(32), "123456").equals(hmacCode("t".repeat(32), "123456"))).toBe(false);
  });
  it("l'empreinte d'un jeton fait 32 octets", () => {
    expect(sha256Token("abc")).toHaveLength(32);
  });
});
