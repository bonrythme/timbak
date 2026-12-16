import { describe, expect, it } from "vitest";
import { checkIssuedAt, requestLinkToken, requestLinkUrl, requestTokenHash, REQUEST_TOKEN_FORMAT, signIssuedAt } from "./link-token.js";

const secret = Buffer.from("x".repeat(32));
const org = "6f1d0c1e-1111-4111-8111-111111111111";

describe("jeton du lien de demande (ADR-045)", () => {
  it("stable, 43 caractères, change avec la version, l'entreprise et le secret", () => {
    const t = requestLinkToken(secret, org, 1);
    expect(t).toMatch(REQUEST_TOKEN_FORMAT);
    expect(requestLinkToken(secret, org, 1)).toBe(t);
    expect(requestLinkToken(secret, org, 2)).not.toBe(t);
    expect(requestLinkToken(secret, "6f1d0c1e-2222-4111-8111-111111111111", 1)).not.toBe(t);
    expect(requestLinkToken(Buffer.from("y".repeat(32)), org, 1)).not.toBe(t);
    expect(requestTokenHash(t)).toMatch(/^[0-9a-f]{64}$/);
  });
  it("adresse : jeton après le #, jamais dans le chemin", () => {
    expect(requestLinkUrl("https://api.timbak.fr/", "abc")).toBe("https://api.timbak.fr/demande#abc");
  });
});

describe("heure d'ouverture signée (ajustement 3 de Nicolas)", () => {
  const sha = requestTokenHash(requestLinkToken(secret, org, 1));
  const other = requestTokenHash(requestLinkToken(secret, org, 2));
  const t0 = new Date("2026-12-16T08:00:00Z");
  const at = (ms: number) => new Date(t0.getTime() + ms);
  const issued = signIssuedAt(secret, sha, t0);
  it("entre 3 s et 24 h, même lien : OK", () => {
    expect(checkIssuedAt(secret, sha, issued, at(3_000))).toBe("OK");
    expect(checkIssuedAt(secret, sha, issued, at(24 * 3_600_000))).toBe("OK");
  });
  it("moins de 3 s : TROP_TOT (201 silencieux)", () => {
    expect(checkIssuedAt(secret, sha, issued, at(2_999))).toBe("TROP_TOT");
  });
  it("plus de 24 h ou signée pour un autre lien : A_RECHARGER (400)", () => {
    expect(checkIssuedAt(secret, sha, issued, at(24 * 3_600_000 + 1))).toBe("A_RECHARGER");
    expect(checkIssuedAt(secret, other, issued, at(10_000))).toBe("A_RECHARGER");
  });
  it("signature fausse, heure retouchée, autre secret ou texte illisible : FORGEE", () => {
    const [ms, tag, sig] = issued.split(".");
    expect(checkIssuedAt(secret, sha, `${Number(ms) - 60_000}.${tag}.${sig}`, at(10_000))).toBe("FORGEE");
    expect(checkIssuedAt(Buffer.from("y".repeat(32)), sha, issued, at(10_000))).toBe("FORGEE");
    expect(checkIssuedAt(secret, sha, `${ms}.${tag}.${"A".repeat(43)}`, at(10_000))).toBe("FORGEE");
    for (const bad of ["", "123", "abc.def.ghi", `${ms}.${tag}`]) expect(checkIssuedAt(secret, sha, bad, at(10_000))).toBe("FORGEE");
  });
});
