import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openToken, sealToken } from "./token-crypto.js";

const key = randomBytes(32);
const orgA = "11111111-1111-4111-8111-111111111111";
const orgB = "22222222-2222-4222-8222-222222222222";

describe("jetons chiffrés", () => {
  it("aller-retour, et deux chiffrements du même jeton diffèrent", () => {
    const a = sealToken('{"refresh":"r1"}', key, orgA);
    const b = sealToken('{"refresh":"r1"}', key, orgA);
    expect(openToken(a, key, orgA)).toBe('{"refresh":"r1"}');
    expect(Buffer.compare(a, b)).not.toBe(0);
    expect(a.toString("utf8")).not.toContain("r1");
  });
  it("altéré, autre entreprise ou autre clé : null", () => {
    const a = sealToken("secret", key, orgA);
    const bad = Buffer.from(a);
    bad[bad.length - 1]! ^= 1;
    expect(openToken(bad, key, orgA)).toBeNull();
    expect(openToken(a, key, orgB)).toBeNull();
    expect(openToken(a, randomBytes(32), orgA)).toBeNull();
    expect(openToken(Buffer.alloc(5), key, orgA)).toBeNull();
  });
  it("clé de mauvaise taille refusée", () => {
    expect(() => sealToken("x", randomBytes(16), orgA)).toThrow();
  });
});
