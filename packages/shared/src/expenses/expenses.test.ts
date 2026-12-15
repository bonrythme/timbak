import { describe, expect, it } from "vitest";
import type { TaxRate } from "../tax-rates/schemas.js";
import { TAX_RATES_2026 } from "../tax-rates/seed-2026.js";
import { DIRECT_CATEGORIES, EXPENSE_CATEGORIES, categoryLabel } from "./categories.js";
import { countedAmount } from "./amount.js";
import { keywordSuggestion } from "./keywords.js";
import { normalizeLabel } from "./normalize.js";
import { linkCandidates, uniqueProposals } from "./links.js";
import { expenseRows, summarizeExpenses, type ExpenseFacts, type RegisterOptions } from "./register.js";

const RATES: readonly TaxRate[] = TAX_RATES_2026;
const VAT: RegisterOptions = { chargesVat: true, isMicro: false, territory: "FR_METRO", rates: RATES };
const FRANCHISE: RegisterOptions = { chargesVat: false, isMicro: true, territory: "FR_METRO", rates: RATES };

const empty = (): ExpenseFacts => ({ received: [], outflows: [], entries: [], classifications: [], links: [], memory: [] });
const rec = (id: string, o: Partial<ExpenseFacts["received"][number]> = {}): ExpenseFacts["received"][number] => ({
  id, on: "2026-12-02", dueOn: "2027-01-01", sellerName: "Point P", sellerSiren: "123456789", number: "F-1", isCreditNote: false, state: "A_REGARDER",
  htCents: 20_000, vatCents: 4_000, ttcCents: 24_000, readable: true, ...o,
});
const out = (id: string, o: Partial<ExpenseFacts["outflows"][number]> = {}): ExpenseFacts["outflows"][number] => ({ id, on: "2026-12-05", label: "PRLV POINT P", amountCents: 24_000, matchKind: null, ...o });
const cls = (source: "RECUE" | "BANQUE" | "SAISIE", id: string, o: Partial<ExpenseFacts["classifications"][number]> = {}): ExpenseFacts["classifications"][number] => ({
  source, id, category: "MATERIAUX", notReason: null, vatMode: source === "RECUE" ? "FACTURE" : "TAUX", vatRateBp: source === "RECUE" ? null : 2000, vatCents: null,
  amountTtcCents: null, amountHtCents: null, suggestedBy: "AUCUN", ...o,
});
const DEC = { start: "2026-12-01", end: "2026-12-31" };

describe("catégories", () => {
  it("14 catégories + pas un frais, 2 directes, libellés sans jargon", () => {
    expect(EXPENSE_CATEGORIES).toHaveLength(15);
    expect(DIRECT_CATEGORIES).toEqual(["MATERIAUX", "SOUS_TRAITANCE"]);
    expect(categoryLabel("COMPTABLE")).toBe("Comptable et conseils");
    expect(categoryLabel("SALAIRES")).toBe("Salaires et charges du personnel");
  });
});

describe("normalizeLabel", () => {
  it("retire préfixes bancaires, chiffres, accents et lettres isolées", () => {
    expect(normalizeLabel("CB TOTAL ST PIERRE 04/12")).toBe("TOTAL ST PIERRE");
    expect(normalizeLabel("PRLV SEPA Orange SA 1234567")).toBe("ORANGE SA");
    expect(normalizeLabel("VIR M. Hoarau")).toBe("HOARAU");
    expect(normalizeLabel("Électricité de France")).toBe("ELECTRICITE DE FRANCE");
    expect(normalizeLabel("Point P")).toBe("POINT");
  });
});

describe("keywordSuggestion", () => {
  it("URSSAF seulement pour une micro ; jamais de TVA", () => {
    expect(keywordSuggestion("URSSAF RHONE ALPES", true)).toEqual({ category: "PAS_UN_FRAIS", notReason: "COTISATIONS_IMPOTS" });
    expect(keywordSuggestion("URSSAF RHONE ALPES", false)).toBeNull();
    expect(keywordSuggestion("TOTAL ST PIERRE", false)).toEqual({ category: "VEHICULE", notReason: null });
    expect(keywordSuggestion("COTIS CARTE AFFAIRES", false)).toEqual({ category: "BANQUE", notReason: null });
    expect(keywordSuggestion("DGFIP IMPOT", false)).toEqual({ category: "PAS_UN_FRAIS", notReason: "COTISATIONS_IMPOTS" });
    expect(keywordSuggestion("BOULANGERIE", false)).toBeNull();
  });
});

describe("countedAmount", () => {
  const b = { source: "BANQUE" as const, ttcCents: 12_000, isCreditNote: false, invoiceHtCents: null, override: null };
  it("taux : HT tiré du TTC (formule des acomptes)", () => {
    expect(countedAmount({ ...b, vat: { mode: "TAUX", rateBp: 2000, cents: null } }, true)).toEqual({ cents: 10_000, vatUnknown: false });
    expect(countedAmount({ ...b, ttcCents: 1_000, vat: { mode: "TAUX", rateBp: 550, cents: null } }, true)).toEqual({ cents: 948, vatUnknown: false });
  });
  it("montant du ticket, sans TVA, non récupérable, je ne sais pas", () => {
    expect(countedAmount({ ...b, ttcCents: 6_240, vat: { mode: "MONTANT", rateBp: null, cents: 1_000 } }, true)!.cents).toBe(5_240);
    expect(countedAmount({ ...b, vat: { mode: "SANS_TVA", rateBp: null, cents: null } }, true)!.cents).toBe(12_000);
    expect(countedAmount({ ...b, vat: { mode: "NON_RECUPERABLE", rateBp: null, cents: null } }, true)!.cents).toBe(12_000);
    expect(countedAmount({ ...b, vat: { mode: "INCONNUE", rateBp: null, cents: null } }, true)).toEqual({ cents: 12_000, vatUnknown: true });
  });
  it("fiche faite en franchise, entreprise passée à la TVA : TTC, TVA à préciser ; franchise : TTC sans question", () => {
    expect(countedAmount({ ...b, vat: { mode: null, rateBp: null, cents: null } }, true)).toEqual({ cents: 12_000, vatUnknown: true });
    expect(countedAmount({ ...b, vat: { mode: "TAUX", rateBp: 2000, cents: null } }, false)).toEqual({ cents: 12_000, vatUnknown: false });
  });
  it("facture reçue : HT, ou TTC si non récupérable ; avoir en négatif ; montants saisis d'une facture illisible", () => {
    const r = { source: "RECUE" as const, ttcCents: 24_000, invoiceHtCents: 20_000, isCreditNote: false, override: null };
    expect(countedAmount({ ...r, vat: { mode: "FACTURE", rateBp: null, cents: null } }, true)!.cents).toBe(20_000);
    expect(countedAmount({ ...r, vat: { mode: "NON_RECUPERABLE", rateBp: null, cents: null } }, true)!.cents).toBe(24_000);
    expect(countedAmount({ ...r, isCreditNote: true, vat: { mode: "FACTURE", rateBp: null, cents: null } }, true)!.cents).toBe(-20_000);
    expect(countedAmount({ ...r, isCreditNote: true, ttcCents: -24_000, invoiceHtCents: -20_000, vat: { mode: "FACTURE", rateBp: null, cents: null } }, true)!.cents).toBe(-20_000);
    expect(countedAmount({ ...r, ttcCents: null, invoiceHtCents: null, override: { ttcCents: 1_200, htCents: 1_000 }, vat: { mode: "FACTURE", rateBp: null, cents: null } }, true)!.cents).toBe(1_000);
    expect(countedAmount({ ...r, isCreditNote: true, vat: { mode: "FACTURE", rateBp: null, cents: null } }, false)!.cents).toBe(-24_000);
  });
});

describe("liens", () => {
  it("montant égal au centime, fenêtre −5 j / échéance + 60 j, jamais un avoir", () => {
    const docs = [
      { key: "RECUE:a", kind: "RECUE" as const, on: "2026-12-02", dueOn: "2027-01-01", ttcCents: 24_000, isCreditNote: false },
      { key: "RECUE:b", kind: "RECUE" as const, on: "2026-12-02", dueOn: null, ttcCents: 24_001, isCreditNote: false },
      { key: "RECUE:c", kind: "RECUE" as const, on: "2026-12-02", dueOn: null, ttcCents: 24_000, isCreditNote: true },
      { key: "SAISIE:d", kind: "SAISIE" as const, on: "2026-11-20", dueOn: null, ttcCents: 24_000, isCreditNote: false },
    ];
    expect(linkCandidates({ amountCents: 24_000, on: "2026-12-05" }, docs).map((d) => d.key)).toEqual(["RECUE:a"]);
    expect(linkCandidates({ amountCents: 24_000, on: "2026-11-27" }, docs).map((d) => d.key)).toEqual(["RECUE:a"]);
    expect(linkCandidates({ amountCents: 24_000, on: "2026-11-25" }, docs).map((d) => d.key)).toEqual(["SAISIE:d"]);
    expect(linkCandidates({ amountCents: 24_000, on: "2027-03-03" }, docs)).toEqual([]);
    expect(linkCandidates({ amountCents: 24_000, on: "2027-03-02" }, docs).map((d) => d.key)).toEqual(["RECUE:a"]);
  });
  it("proposition seulement si unique dans les deux sens", () => {
    const d = (key: string) => ({ key, kind: "RECUE" as const, on: "2026-12-02", dueOn: null, ttcCents: 5_000, isCreditNote: false });
    expect(uniqueProposals([{ id: "x", amountCents: 5_000, on: "2026-12-03" }], [d("RECUE:1")])).toEqual(new Map([["x", "RECUE:1"]]));
    expect(uniqueProposals([{ id: "x", amountCents: 5_000, on: "2026-12-03" }], [d("RECUE:1"), d("RECUE:2")]).size).toBe(0);
    expect(uniqueProposals([{ id: "x", amountCents: 5_000, on: "2026-12-03" }, { id: "y", amountCents: 5_000, on: "2026-12-04" }], [d("RECUE:1")]).size).toBe(0);
  });
});

describe("registre", () => {
  it("facture refusée absente ; « Ancienne » à classer ; avoir en négatif une fois classé", () => {
    const f = empty();
    f.received = [rec("a", { state: "REFUSEE" }), rec("b", { state: "ANCIENNE" }), rec("c", { isCreditNote: true, ttcCents: 1_200, htCents: 1_000, vatCents: 200 })];
    f.classifications = [cls("RECUE", "c")];
    const rows = expenseRows(f, VAT);
    expect(rows.map((r) => r.key).sort()).toEqual(["RECUE:b", "RECUE:c"]);
    const s = summarizeExpenses(rows, DEC);
    expect(s.toClassify).toEqual({ count: 1, cents: 24_000 });
    expect(s.totalCents).toBe(-1_000);
  });

  it("sorties pointées dans Ma banque : URSSAF/TVA et paiements clients repris d'office, « Ignorée » reste à classer, entrées jamais", () => {
    const f = empty();
    f.outflows = [out("u", { matchKind: "URSSAF", label: "URSSAF" }), out("p", { matchKind: "PAIEMENT_RELIE", label: "VIR REMB" }), out("i", { matchKind: "IGNOREE", label: "CB BOULANGERIE", amountCents: 1_500 })];
    const rows = expenseRows(f, VAT);
    expect(rows.find((r) => r.key === "BANQUE:u")).toMatchObject({ status: "AUTO", autoReason: "COTISATIONS_TVA", countedCents: null });
    expect(rows.find((r) => r.key === "BANQUE:p")).toMatchObject({ status: "AUTO", autoReason: "VENTES" });
    expect(rows.find((r) => r.key === "BANQUE:i")).toMatchObject({ status: "A_CLASSER" });
    expect(summarizeExpenses(rows, DEC).toClassify).toEqual({ count: 1, cents: 1_500 });
  });

  it("sortie reliée : comptée une fois, par le document, à sa date ; fiche de la sortie ignorée tant que reliée", () => {
    const f = empty();
    f.received = [rec("a", { on: "2026-11-28" })];
    f.outflows = [out("o", { on: "2026-12-05" })];
    f.classifications = [cls("RECUE", "a"), cls("BANQUE", "o", { category: "AUTRES" })];
    f.links = [{ bankLineId: "o", docKey: "RECUE:a" }];
    const rows = expenseRows(f, VAT);
    expect(rows.map((r) => r.key)).toEqual(["RECUE:a"]);
    expect(rows[0]).toMatchObject({ on: "2026-11-28", linkedBankLineId: "o", countedCents: 20_000, category: "MATERIAUX" });
    expect(summarizeExpenses(rows, DEC).totalCents).toBe(0);
    expect(summarizeExpenses(rows, { start: "2026-11-01", end: "2026-11-30" }).totalCents).toBe(20_000);
  });

  it("facture reliée puis refusée : le lien est ignoré, la sortie revient avec sa fiche (ou à classer)", () => {
    const f = empty();
    f.received = [rec("a", { state: "REFUSEE" })];
    f.outflows = [out("o"), out("o2", { amountCents: 9_000, label: "CB X" })];
    f.classifications = [cls("BANQUE", "o", { category: "AUTRES" })];
    f.links = [{ bankLineId: "o", docKey: "RECUE:a" }, { bankLineId: "o2", docKey: "RECUE:a" }];
    const rows = expenseRows(f, VAT);
    expect(rows.find((r) => r.key === "BANQUE:o")).toMatchObject({ status: "CLASSE", category: "AUTRES", countedCents: 20_000 });
    expect(rows.find((r) => r.key === "BANQUE:o2")).toMatchObject({ status: "A_CLASSER" });
  });

  it("sortie proposée au lien et non classée : montrée sous son document, pas comptée à part", () => {
    const f = empty();
    f.received = [rec("a")];
    f.outflows = [out("o")];
    const rows = expenseRows(f, VAT);
    expect(rows.map((r) => [r.key, r.underDoc ?? null])).toEqual([["RECUE:a", null], ["BANQUE:o", "RECUE:a"]]);
    expect(rows[0]!.linkProposal).toMatchObject({ bankLineId: "o", amountCents: 24_000 });
    expect(summarizeExpenses(rows, DEC).toClassify).toEqual({ count: 1, cents: 24_000 });
  });

  it("revue I1 : document déjà classé, sortie de même montant sans rapport : la sortie reste à classer et se compte dans le rappel", () => {
    const f = empty();
    f.entries = [{ id: "e", on: "2026-12-03", supplier: "Quincaillerie", label: null, ttcCents: 2_000 }];
    f.classifications = [cls("SAISIE", "e", { vatMode: "SANS_TVA", vatRateBp: null })];
    f.outflows = [out("o", { on: "2026-12-05", label: "CB BRICO", amountCents: 2_000 })];
    const rows = expenseRows(f, VAT);
    const line = rows.find((r) => r.key === "BANQUE:o")!;
    expect(line).toMatchObject({ status: "A_CLASSER", underDoc: "SAISIE:e" });
    expect(line.suggestion?.safe ?? false).toBe(false);
    expect(summarizeExpenses(rows, DEC)).toMatchObject({ totalCents: 2_000, toClassify: { count: 1, cents: 2_000 } });
  });

  it("revue I2 : plusieurs documents possibles pour une sortie : aucune proposition sûre", () => {
    const f = empty();
    f.received = [rec("n", { on: "2026-11-20", sellerName: "Orange", ttcCents: 3_999, htCents: 3_333 }), rec("d", { on: "2026-12-02", sellerName: "Orange", ttcCents: 3_999, htCents: 3_333 })];
    f.outflows = [out("o", { label: "PRLV SEPA ORANGE", amountCents: 3_999 })];
    f.memory = [{ siren: "123456789", name: "Orange", category: "TELEPHONE", notReason: null, vatMode: "FACTURE", vatRateBp: null, vatCents: null, updatedAt: "2026-10-01T00:00:00Z" },
      { siren: null, name: "PRLV ORANGE", category: "TELEPHONE", notReason: null, vatMode: "TAUX", vatRateBp: 2000, vatCents: null, updatedAt: "2026-10-01T00:00:00Z" }];
    const rows = expenseRows(f, VAT);
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r.suggestion?.safe ?? false).toBe(false);
  });

  it("facture illisible sans montants saisis : reste à classer même avec une fiche", () => {
    const f = empty();
    f.received = [rec("a", { readable: false, ttcCents: null, htCents: null, vatCents: null })];
    f.classifications = [cls("RECUE", "a")];
    expect(expenseRows(f, VAT)[0]).toMatchObject({ status: "A_CLASSER", needsAmounts: true });
  });

  it("TVA à préciser et totaux par catégorie, directs et négatifs", () => {
    const f = empty();
    f.outflows = [out("o1", { label: "CB X", amountCents: 6_240 }), out("o2", { label: "CB Y", amountCents: 12_000 })];
    f.received = [rec("a")];
    f.classifications = [cls("BANQUE", "o1", { category: "VEHICULE", vatMode: "INCONNUE", vatRateBp: null }), cls("BANQUE", "o2", { category: "SOUS_TRAITANCE" }), cls("RECUE", "a")];
    const s = summarizeExpenses(expenseRows(f, VAT), DEC);
    expect(s.vatUnknownCents).toBe(6_240);
    expect(s.directCents).toBe(30_000);
    expect(s.totalCents).toBe(36_240);
    expect(s.byCategory.get("VEHICULE")).toBe(6_240);
  });

  it("pas un frais : jamais compté", () => {
    const f = empty();
    f.outflows = [out("o", { label: "VIR PERSO" })];
    f.classifications = [cls("BANQUE", "o", { category: "PAS_UN_FRAIS", notReason: "REMUNERATION_PERSO", vatMode: null, vatRateBp: null })];
    const rows = expenseRows(f, VAT);
    expect(rows[0]).toMatchObject({ status: "PAS_UN_FRAIS", countedCents: null });
    expect(summarizeExpenses(rows, DEC)).toMatchObject({ totalCents: 0, toClassify: { count: 0, cents: 0 } });
  });
});

describe("propositions (même fournisseur, mots connus)", () => {
  const mem = (o: Partial<ExpenseFacts["memory"][number]>): ExpenseFacts["memory"][number] => ({
    siren: null, name: "PRLV ORANGE SA", category: "TELEPHONE", notReason: null, vatMode: "TAUX", vatRateBp: 2000, vatCents: null, updatedAt: "2026-11-10T10:00:00Z", ...o,
  });
  const one = (m: ExpenseFacts["memory"], opts = VAT, o: Partial<ExpenseFacts["outflows"][number]> = {}) => {
    const f = empty();
    f.outflows = [out("o", { label: "PRLV SEPA ORANGE SA 88", amountCents: 3_999, ...o })];
    f.memory = m;
    return expenseRows(f, opts)[0]!.suggestion;
  };
  it("même libellé, taux encore valable : sûre, TVA recopiée", () => {
    expect(one([mem({})])).toEqual({ category: "TELEPHONE", notReason: null, by: "FOURNISSEUR", safe: true, vat: { mode: "TAUX", rateBp: 2000, cents: null } });
  });
  it("taux absent de la table à la date du nouveau frais : catégorie seule, pas sûre", () => {
    expect(one([mem({ vatRateBp: 850 })])).toMatchObject({ category: "TELEPHONE", safe: false, vat: null });
  });
  it("MONTANT, INCONNUE ou vide : jamais recopiés, jamais sûrs", () => {
    for (const m of [mem({ vatMode: "MONTANT", vatRateBp: null, vatCents: 600 }), mem({ vatMode: "INCONNUE", vatRateBp: null }), mem({ vatMode: null, vatRateBp: null })]) {
      expect(one([m])).toMatchObject({ category: "TELEPHONE", safe: false, vat: null });
    }
  });
  it("SANS_TVA et NON_RECUPERABLE recopiés ; la fiche la plus récente l'emporte", () => {
    expect(one([mem({ vatMode: "SANS_TVA", vatRateBp: null }), mem({ category: "AUTRES", updatedAt: "2026-01-01T00:00:00Z" })])).toMatchObject({ safe: true, vat: { mode: "SANS_TVA" } });
    expect(one([mem({ vatMode: "NON_RECUPERABLE", vatRateBp: null })])).toMatchObject({ safe: true, vat: { mode: "NON_RECUPERABLE" } });
  });
  it("franchise : sûre sans TVA ; pas un frais : sûre sans TVA", () => {
    expect(one([mem({ vatMode: null, vatRateBp: null })], FRANCHISE)).toEqual({ category: "TELEPHONE", notReason: null, by: "FOURNISSEUR", safe: true, vat: null });
    expect(one([mem({ category: "PAS_UN_FRAIS", notReason: "VIREMENT_INTERNE", vatMode: null, vatRateBp: null })])).toMatchObject({ safe: true, vat: null });
  });
  it("facture reçue : même SIREN, TVA de la facture ; mots connus jamais sûrs", () => {
    const f = empty();
    f.received = [rec("a", { sellerName: "Autre nom" })];
    f.memory = [mem({ siren: "123456789", name: "Point P", category: "MATERIAUX", vatMode: "FACTURE", vatRateBp: null })];
    expect(expenseRows(f, VAT)[0]!.suggestion).toEqual({ category: "MATERIAUX", notReason: null, by: "FOURNISSEUR", safe: true, vat: { mode: "FACTURE", rateBp: null, cents: null } });
    expect(one([], VAT, { label: "CB TOTAL ST PIERRE" })).toEqual({ category: "VEHICULE", notReason: null, by: "MOTS", safe: false, vat: null });
  });
  it("revue I3 : libellé réduit à un mot de banque (chèque, retrait…) : jamais sûr, jamais de TVA", () => {
    expect(one([mem({ name: "CHEQUE 1234567", category: "MATERIAUX" })], VAT, { label: "CHEQUE 7654321" })).toMatchObject({ category: "MATERIAUX", safe: false, vat: null });
    expect(one([mem({ name: "RETRAIT DAB 12/11", category: "AUTRES", vatMode: "SANS_TVA", vatRateBp: null })], VAT, { label: "RETRAIT DAB 03/12" })).toMatchObject({ safe: false, vat: null });
  });

  it("une facture d'origine FACTURE ne donne jamais sa TVA à une sortie", () => {
    expect(one([mem({ vatMode: "FACTURE", vatRateBp: null })])).toMatchObject({ safe: false, vat: null });
  });
  it("document avec une proposition de lien en attente : jamais sûr", () => {
    const f = empty();
    f.received = [rec("a")];
    f.outflows = [out("o")];
    f.memory = [mem({ siren: "123456789", name: "Point P", category: "MATERIAUX", vatMode: "FACTURE", vatRateBp: null })];
    expect(expenseRows(f, VAT)[0]!.suggestion).toMatchObject({ safe: false });
  });
});
