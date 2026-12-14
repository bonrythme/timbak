import { describe, expect, it } from "vitest";
import { clientInputSchema, quoteDraftInputSchema, quoteSettingsSchema } from "./schemas.js";

const line = { catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 2_500, unitPriceCents: 4_500, vatCategory: "NORMAL" };
const draft = { clientId: null, site: null, note: null, validityDays: 30, depositBp: null, lines: [line] };

describe("clientInputSchema", () => {
  const ok = { name: "Mme Payet", email: null, phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null };
  it("accepte une fiche minimale", () => expect(clientInputSchema.safeParse(ok).success).toBe(true));
  it("vide → null", () => expect(clientInputSchema.parse({ ...ok, email: "", phone: " " }).email).toBeNull());
  it("refuse email invalide, caractère de contrôle, clé en trop", () => {
    expect(clientInputSchema.safeParse({ ...ok, email: "pas-un-email" }).success).toBe(false);
    expect(clientInputSchema.safeParse({ ...ok, name: "a\u0000b" }).success).toBe(false);
    expect(clientInputSchema.safeParse({ ...ok, x: 1 }).success).toBe(false);
    expect(clientInputSchema.safeParse({ ...ok, name: " " }).success).toBe(false);
  });
});

describe("quoteDraftInputSchema", () => {
  it("accepte un brouillon", () => expect(quoteDraftInputSchema.safeParse(draft).success).toBe(true));
  it("accepte un brouillon sans ligne (enregistrement automatique)", () => expect(quoteDraftInputSchema.safeParse({ ...draft, lines: [] }).success).toBe(true));
  it("refuse 201 lignes", () => expect(quoteDraftInputSchema.safeParse({ ...draft, lines: Array(201).fill(line) }).success).toBe(false));
  it("refuse une quantité nulle, décimale sur une pièce, un prix négatif ou flottant", () => {
    for (const bad of [{ qtyMilli: 0 }, { unit: "PIECE", qtyMilli: 1_500 }, { unitPriceCents: -1 }, { unitPriceCents: 1.5 }, { vatCategory: "INCONNU" }])
      expect(quoteDraftInputSchema.safeParse({ ...draft, lines: [{ ...line, ...bad }] }).success).toBe(false);
  });
  it("refuse une validité ou un acompte hors bornes", () => {
    expect(quoteDraftInputSchema.safeParse({ ...draft, validityDays: 0 }).success).toBe(false);
    expect(quoteDraftInputSchema.safeParse({ ...draft, depositBp: 10_001 }).success).toBe(false);
  });
});

describe("quoteSettingsSchema", () => {
  it("accepte les réglages par défaut", () =>
    expect(quoteSettingsSchema.safeParse({ validityDays: 30, paymentTerms: "Paiement à réception de facture", depositBp: null, freeQuote: true, insurerName: null, insurancePolicy: null, insuranceArea: null }).success).toBe(true));
});

describe("textes copiés-collés", () => {
  it("tabulation → espace ; retour à la ligne gardé dans la note, refusé dans le nom", () => {
    const d = quoteDraftInputSchema.parse({ ...draft, note: "col1\tcol2\r\nsuite" });
    expect(d.note).toBe("col1 col2\nsuite");
    expect(clientInputSchema.safeParse({ name: "a\nb", email: null, phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null }).success).toBe(false);
  });
  it("refuse les caractères de contrôle 128–159 comme la base", () => {
    expect(quoteDraftInputSchema.safeParse({ ...draft, note: "a\u0085b" }).success).toBe(false);
    expect(quoteDraftInputSchema.safeParse({ ...draft, lines: [{ ...line, label: "a\u009fb" }] }).success).toBe(false);
  });
});
