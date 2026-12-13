import { describe, expect, it } from "vitest";
import { companyMemorySchema, EMPTY_COMPANY_MEMORY, type CompanyMemory } from "./company-memory.js";
import {
  buildMemoryProposal,
  INVOICE_ANNOTATION_JSON_SCHEMA,
  memoryProposalResponseSchema,
  parsePrintedEuros,
  sanitizeOfferLabel,
  toInvoiceExtraction,
  type InvoiceExtraction,
} from "./memory-import.js";

describe("parsePrintedEuros", () => {
  it.each([
    ["1 250,00 € HT", 125000],
    ["90", 9000],
    ["90,5 €", 9050],
    ["1.250,00", 125000],
    ["1,250.00", 125000],
    [" 450,00 €", 45000],
    ["45 € TTC", 4500],
    ["0,99", 99],
    ["1 000 000,00", 100_000_000],
    ["12,345", 1_234_500],
    ["1.250", 125_000],
  ])("%s → %i", (text, cents) => expect(parsePrintedEuros(text)).toBe(cents));

  it.each(["-20,00", "gratuit", "1 000 000,01", "", "1,2,3", "€", "90,00 / h"])("%s → null", (text) => expect(parsePrintedEuros(text)).toBeNull());
});

describe("sanitizeOfferLabel", () => {
  it("nettoie contrôles et espaces", () => expect(sanitizeOfferLabel("  Pose\u0000  carrelage​ ")).toBe("Pose carrelage"));
  it("coupe à 80 caractères", () => expect(sanitizeOfferLabel("a".repeat(100))).toBe("a".repeat(80)));
  it("ne coupe pas un émoji en deux", () => expect([...sanitizeOfferLabel(`${"a".repeat(79)}😀😀`)!].length).toBe(80));
  it.each(["jean@x.fr", "Tél 0692123456", "FR76 3000 6000 0112 3456 7890 189", "SIRET 123 456 789 00012", "", "   ", "06 92 12 34 56", "ｊｅａｎ＠ｘ.ｆｒ", "０６９２１２３４５６"])("%s écarté", (t) =>
    expect(sanitizeOfferLabel(t)).toBeNull(),
  );
  it("garde un libellé avec des chiffres courts", () => expect(sanitizeOfferLabel("Câble 2,5 mm² (lot de 10)")).toBe("Câble 2,5 mm² (lot de 10)"));
});

const raw = (over: Partial<{ kind: string; lines: { label: string; unitPriceText: string | null }[]; clientAddress: string }> = {}) => ({
  kind: "FACTURE",
  lines: [{ label: "Pose carrelage", unitPriceText: "40,00 €" }],
  clientAddress: "VOUS",
  ...over,
});

describe("toInvoiceExtraction", () => {
  it("facture valide", () =>
    expect(toInvoiceExtraction(raw())).toEqual({ kind: "FACTURE", offers: [{ label: "Pose carrelage", priceCents: 4000 }], clientAddress: "VOUS" }));
  it("AUTRE → PAS_UNE_FACTURE", () => expect(toInvoiceExtraction(raw({ kind: "AUTRE" }))).toBe("PAS_UNE_FACTURE"));
  it.each([null, "texte", {}, { ...raw(), extra: 1 }, raw({ kind: "BON" }), raw({ clientAddress: "IL" })])("forme invalide → ILLISIBLE", (r) =>
    expect(toInvoiceExtraction(r)).toBe("ILLISIBLE"),
  );
  it("25 lignes → 20", () => {
    const lines = Array.from({ length: 25 }, (_, i) => ({ label: `Article ${i}`, unitPriceText: "1" }));
    const r = toInvoiceExtraction(raw({ lines }));
    expect(r !== "ILLISIBLE" && r !== "PAS_UNE_FACTURE" && r.offers.length).toBe(20);
  });
  it("INCONNU → null, lignes piégées écartées, prix illisible → null", () => {
    const r = toInvoiceExtraction(
      raw({
        clientAddress: "INCONNU",
        lines: [
          { label: "Contact : client@exemple.fr", unitPriceText: "10" },
          { label: "Dépannage", unitPriceText: "sur devis" },
          { label: "IBAN FR7630006000011234567890189", unitPriceText: null },
        ],
      }),
    );
    expect(r).toEqual({ kind: "FACTURE", offers: [{ label: "Dépannage", priceCents: null }], clientAddress: null });
  });
  it("le schéma envoyé au fournisseur est fermé", () => {
    expect(INVOICE_ANNOTATION_JSON_SCHEMA).toMatchObject({ type: "object", additionalProperties: false, required: ["kind", "lines", "clientAddress"] });
  });
});

const ex = (offers: [string, number | null][], clientAddress: "VOUS" | "TU" | null = null): InvoiceExtraction => ({
  kind: "FACTURE",
  offers: offers.map(([label, priceCents]) => ({ label, priceCents })),
  clientAddress,
});

describe("buildMemoryProposal", () => {
  const current: CompanyMemory = { ...EMPTY_COMPANY_MEMORY, workDays: ["MON"], workHours: { start: "08:00", end: "17:00" }, tone: "SOBRE", clientAddress: "TU" };

  it("fusionne et fait la moyenne arrondie au plus proche", () => {
    const m = buildMemoryProposal([ex([["Pose carrelage", 4000]]), ex([["pose  CARRELAGE", 4501]])], EMPTY_COMPANY_MEMORY);
    expect(m.offers).toEqual([{ label: "Pose carrelage", usualPriceCents: 4251 }]);
  });
  it("demi-centime arrondi vers le haut ; prix absent ignoré dans la moyenne", () => {
    expect(buildMemoryProposal([ex([["A", 1]]), ex([["a", 2]])], EMPTY_COMPANY_MEMORY).offers[0]!.usualPriceCents).toBe(2);
    expect(buildMemoryProposal([ex([["A", null]]), ex([["a", 300]])], EMPTY_COMPANY_MEMORY).offers[0]!.usualPriceCents).toBe(300);
    expect(buildMemoryProposal([ex([["A", null]])], EMPTY_COMPANY_MEMORY).offers[0]!.usualPriceCents).toBeNull();
  });
  it("fusion insensible aux accents", () => {
    expect(buildMemoryProposal([ex([["Réparation", 100], ["reparation", 300]])], EMPTY_COMPANY_MEMORY).offers).toEqual([{ label: "Réparation", usualPriceCents: 200 }]);
  });
  it("tri par apparitions puis par ordre, 5 au plus", () => {
    const m = buildMemoryProposal([ex([["A", 1], ["B", 1], ["C", 1], ["D", 1], ["E", 1], ["F", 1], ["G", 1]]), ex([["G", 1]])], EMPTY_COMPANY_MEMORY);
    expect(m.offers.map((o) => o.label)).toEqual(["G", "A", "B", "C", "D"]);
  });
  it("garde les saisies du dirigeant en tête, sans doublon ni écrasement", () => {
    const mine = { ...EMPTY_COMPANY_MEMORY, offers: [{ label: "Pose carrelage", usualPriceCents: 5000 }, { label: "B", usualPriceCents: null }, { label: "C", usualPriceCents: 1 }, { label: "D", usualPriceCents: 2 }] };
    const m = buildMemoryProposal([ex([["pose carrelage", 4000], ["X", 700], ["Y", 800]])], mine);
    expect(m.offers).toEqual([...mine.offers, { label: "X", usualPriceCents: 700 }]);
  });
  it("vous/tu : concordance seulement", () => {
    expect(buildMemoryProposal([ex([], "VOUS"), ex([], "TU")], current).clientAddress).toBe("TU");
    expect(buildMemoryProposal([ex([], "VOUS"), ex([], null)], current).clientAddress).toBe("VOUS");
    expect(buildMemoryProposal([ex([], null)], current).clientAddress).toBe("TU");
  });
  it("agenda et ton intouchés ; résultat valide", () => {
    const m = buildMemoryProposal([ex([["A", 1]], "VOUS")], current);
    expect({ workDays: m.workDays, workHours: m.workHours, tone: m.tone }).toEqual({ workDays: ["MON"], workHours: { start: "08:00", end: "17:00" }, tone: "SOBRE" });
    expect(companyMemorySchema.parse(m)).toEqual(m);
  });
  it("aucune extraction → mémoire actuelle", () => expect(buildMemoryProposal([], current)).toEqual(current));
});

describe("memoryProposalResponseSchema", () => {
  it("accepte succès et raisons connues, refuse le reste", () => {
    expect(memoryProposalResponseSchema.safeParse({ ok: true, extraction: ex([["A", 1]]) }).success).toBe(true);
    expect(memoryProposalResponseSchema.safeParse({ ok: false, reason: "BUDGET" }).success).toBe(true);
    expect(memoryProposalResponseSchema.safeParse({ ok: false, reason: "AUTRE" }).success).toBe(false);
  });
});
