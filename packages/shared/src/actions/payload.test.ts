import { describe, expect, it } from "vitest";
import { canonicalJson, parseActionPayload, payloadHashInput } from "./payload.js";
import { emailPayloadSchema } from "./schemas.js";

const email = { to: "client@exemple.invalid", subject: "Votre devis", text: "Bonjour,\nVoici le devis." };

describe("canonicalJson", () => {
  it("trie les clés récursivement", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });
  it("garde l'ordre des tableaux et les chaînes échappées", () => {
    expect(canonicalJson({ l: [2, 1], s: 'a"b' })).toBe('{"l":[2,1],"s":"a\\"b"}');
  });
});

describe("payloadHashInput", () => {
  it("même contenu, ordre de clés différent → même entrée d'empreinte", () => {
    expect(payloadHashInput("EMAIL", { text: email.text, subject: email.subject, to: email.to })).toBe(payloadHashInput("EMAIL", email));
  });
  it("un caractère de texte changé → entrée différente", () => {
    expect(payloadHashInput("EMAIL", { ...email, text: email.text + "!" })).not.toBe(payloadHashInput("EMAIL", email));
  });
});

describe("emailPayloadSchema", () => {
  it("accepte un email simple, et du texte qui ressemble à du HTML (c'est du texte)", () => {
    expect(emailPayloadSchema.safeParse(email).success).toBe(true);
    expect(emailPayloadSchema.safeParse({ ...email, text: "<script>alert(1)</script>" }).success).toBe(true);
    expect(emailPayloadSchema.safeParse({ ...email, toName: "Garage Hoarau" }).success).toBe(true);
  });
  it.each([
    ["objet sur deux lignes", { ...email, subject: "a\nb" }],
    ["caractère de contrôle dans le texte", { ...email, text: "a\u0007b" }],
    ["adresse invalide", { ...email, to: "pas-une-adresse" }],
    ["clé inconnue", { ...email, cc: "x@exemple.fr" }],
    ["objet vide", { ...email, subject: " " }],
    ["texte trop long", { ...email, text: "a".repeat(20_001) }],
    ["nom avec saut de ligne", { ...email, toName: "a\nb" }],
  ])("refuse : %s", (_label, value) => {
    expect(emailPayloadSchema.safeParse(value).success).toBe(false);
  });
});

describe("parseActionPayload", () => {
  it("valide selon le type", () => {
    expect(parseActionPayload("EMAIL", email)).toEqual({ ok: true, payload: email });
    expect(parseActionPayload("EMAIL", { to: "x" })).toEqual({ ok: false });
    expect(parseActionPayload("INCONNU" as never, email)).toEqual({ ok: false });
  });
});

describe("quoteEmailPayloadSchema (T2.2 étape 2)", () => {
  const ok = {
    quoteId: "7d1f6a2e-3c4b-4e5f-8a9b-0c1d2e3f4a5b",
    quoteNumber: "D-2026-0001",
    pdfSha256: "a".repeat(64),
    totalTtcCents: 125400,
    to: "client@exemple.invalid",
    subject: "Devis D-2026-0001",
    text: "Bonjour,\nVoici le devis.",
  };
  it("accepte un envoi de devis complet", () => {
    expect(parseActionPayload("QUOTE_EMAIL", ok).ok).toBe(true);
  });
  it("refuse une clé en plus (ex. un PDF recopié)", () => {
    expect(parseActionPayload("QUOTE_EMAIL", { ...ok, pdf: "JVBERi0" }).ok).toBe(false);
  });
  it("refuse une empreinte en majuscules et un numéro mal formé", () => {
    expect(parseActionPayload("QUOTE_EMAIL", { ...ok, pdfSha256: "A".repeat(64) }).ok).toBe(false);
    expect(parseActionPayload("QUOTE_EMAIL", { ...ok, quoteNumber: "D-26-1" }).ok).toBe(false);
  });
  it("un email simple n'est pas un envoi de devis, et inversement", () => {
    expect(parseActionPayload("QUOTE_EMAIL", email).ok).toBe(false);
    expect(parseActionPayload("EMAIL", ok).ok).toBe(false);
  });
});
