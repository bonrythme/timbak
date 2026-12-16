import { describe, expect, it } from "vitest";
import { INBOUND_ALPHABET, inboundAddress, inboundTokenHash, inboundTokenOf, newInboundToken } from "./inbound-address.js";

describe("adresse de transfert", () => {
  it("jeton de 20 caractères sans caractère ambigu, jamais deux fois le même", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const t = newInboundToken();
      expect(t).toMatch(/^[a-z0-9]{20}$/);
      for (const c of t) expect(INBOUND_ALPHABET).toContain(c);
      seen.add(t);
    }
    expect(seen.size).toBe(200);
    expect(INBOUND_ALPHABET).not.toMatch(/[lo01]/);
  });

  it("adresse reconnue sans tenir compte de la casse ; sous-adresse, autre domaine, mauvais jeton refusés", () => {
    const t = "abcdefghijkmnpqrstuv";
    const a = inboundAddress(t, "recu.timbak.fr");
    expect(a).toBe("demandes-abcdefghijkmnpqrstuv@recu.timbak.fr");
    expect(inboundTokenOf(a, "recu.timbak.fr")).toBe(t);
    expect(inboundTokenOf(` ${a.toUpperCase()} `, "recu.timbak.fr")).toBe(t);
    expect(inboundTokenOf("demandes-abcdefghijkmnpqrstuv+x@recu.timbak.fr", "recu.timbak.fr")).toBeNull();
    expect(inboundTokenOf(a, "autre.fr")).toBeNull();
    expect(inboundTokenOf("demandes-abcdefghijkmnpqrst@recu.timbak.fr", "recu.timbak.fr")).toBeNull();
    expect(inboundTokenOf("demandes-abcdefghijkmnpqrst0@recu.timbak.fr", "recu.timbak.fr")).toBeNull();
    expect(inboundTokenOf("contact@recu.timbak.fr", "recu.timbak.fr")).toBeNull();
    expect(inboundTokenHash(t)).toMatch(/^[0-9a-f]{64}$/);
  });
});
