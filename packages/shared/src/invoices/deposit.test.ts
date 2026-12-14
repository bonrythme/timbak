import { describe, expect, it } from "vitest";
import { documentTotals, type RateTotal } from "../documents/totals.js";
import { balanceAfterDeposits, depositAmountCents, depositLineLabel, depositRemainingCents, splitDeposit, splitDepositOnRest, sumByRate } from "./deposit.js";

const ttcOf = (byRate: RateTotal[]) => byRate.reduce((s, r) => s + r.baseCents + r.vatCents, 0);

describe("montant de l'acompte", () => {
  const quote = { totalTtcCents: 45_360, depositCents: 13_608 };
  it("acompte prévu au devis : à l'identique", () => {
    expect(depositAmountCents("DEVIS", null, quote)).toBe(13_608);
    expect(depositAmountCents("DEVIS", null, { totalTtcCents: 45_360, depositCents: null })).toBeNull();
  });
  it("pourcentage du TTC du devis, arrondi au centime", () => {
    expect(depositAmountCents("POURCENTAGE", 3000, quote)).toBe(13_608);
    expect(depositAmountCents("POURCENTAGE", 3333, { totalTtcCents: 10_001, depositCents: null })).toBe(3333);
    expect(depositAmountCents("POURCENTAGE", 10_000, quote)).toBe(45_360);
  });
  it("montant saisi", () => {
    expect(depositAmountCents("MONTANT", 5000, quote)).toBe(5000);
  });
  it("reste du devis = TTC − acomptes vivants", () => {
    expect(depositRemainingCents(45_360, [])).toBe(45_360);
    expect(depositRemainingCents(45_360, [13_608, 20_000])).toBe(11_752);
    expect(depositRemainingCents(45_360, [45_360])).toBe(0);
  });
});

describe("répartition par taux et TVA contenue dans le montant", () => {
  it("un taux : 136,08 € à 20 % → HT 113,40 €, TVA 22,68 €", () => {
    const t = splitDeposit(13_608, [{ vatBp: 2000, weightCents: 45_360 }], true);
    expect(t.byRate).toEqual([{ vatBp: 2000, baseCents: 11_340, vatCents: 2268 }]);
    expect(t).toMatchObject({ totalHtCents: 11_340, totalVatCents: 2268, totalTtcCents: 13_608 });
  });
  it("centimes impairs : la somme tombe toujours juste", () => {
    const t = splitDeposit(10_001, [{ vatBp: 2000, weightCents: 1 }], true);
    expect(t.totalTtcCents).toBe(10_001);
    expect(t.byRate[0]!.baseCents).toBe(8334);
  });
  it("deux taux : au prorata du TTC, plus grand reste", () => {
    const t = splitDeposit(10_001, [
      { vatBp: 2000, weightCents: 12_000 },
      { vatBp: 1000, weightCents: 11_000 },
    ], true);
    expect(ttcOf(t.byRate)).toBe(10_001);
    expect(t.totalTtcCents).toBe(10_001);
    expect(t.byRate.map((r) => r.vatBp)).toEqual([2000, 1000]);
    expect(t.byRate[0]!.baseCents + t.byRate[0]!.vatCents).toBe(5218);
    expect(t.byRate[1]!.baseCents + t.byRate[1]!.vatCents).toBe(4783);
  });
  it("trois taux, dont un sans part : la ligne vide disparaît", () => {
    const t = splitDeposit(3, [
      { vatBp: 2000, weightCents: 100 },
      { vatBp: 1000, weightCents: 100 },
      { vatBp: 550, weightCents: 1 },
    ], true);
    expect(t.totalTtcCents).toBe(3);
    expect(t.byRate.every((r) => r.baseCents + r.vatCents > 0)).toBe(true);
  });
  it("ex æquo : le taux le plus élevé prend le centime", () => {
    const t = splitDeposit(1, [
      { vatBp: 1000, weightCents: 50 },
      { vatBp: 2000, weightCents: 50 },
    ], true);
    expect(t.byRate).toEqual([{ vatBp: 2000, baseCents: 1, vatCents: 0 }]);
  });
  it("sans TVA : le montant est la base", () => {
    const t = splitDeposit(8500, [{ vatBp: 0, weightCents: 1 }], false);
    expect(t).toMatchObject({ byRate: [], totalHtCents: 8500, totalVatCents: 0, totalTtcCents: 8500 });
  });
  it("refuse un montant nul ou sans base de répartition", () => {
    expect(() => splitDeposit(0, [{ vatBp: 2000, weightCents: 1 }], true)).toThrow();
    expect(() => splitDeposit(100, [], true)).toThrow();
  });
});

describe("solde = travaux − acomptes, taux par taux", () => {
  const works = documentTotals([{ qtyMilli: 2000, unitPriceCents: 18_900, vatBp: 2000 }], { chargesVat: true });
  it("453,60 € − 136,08 € → reste HT 264,60 €, TVA 52,92 €, TTC 317,52 €", () => {
    const dep = splitDeposit(13_608, [{ vatBp: 2000, weightCents: 45_360 }], true);
    const r = balanceAfterDeposits(works, dep.byRate, true);
    expect(r).toMatchObject({ totalHtCents: 26_460, totalVatCents: 5292, totalTtcCents: 31_752, byRate: [{ vatBp: 2000, baseCents: 26_460, vatCents: 5292 }] });
  });
  it("sans acompte : le solde est la facture complète", () => {
    expect(balanceAfterDeposits(works, [], true)).toEqual(works);
  });
  it("acomptes supérieurs aux travaux pour un taux : refus qui nomme le taux", () => {
    const r = balanceAfterDeposits(works, [{ vatBp: 1000, baseCents: 100, vatCents: 10 }], true);
    expect(r).toEqual({ error: "ACOMPTES_SUPERIEURS", vatBp: 1000 });
  });
  it("sans TVA : différence des totaux HT", () => {
    const w = documentTotals([{ qtyMilli: 1000, unitPriceCents: 8500, vatBp: 0 }], { chargesVat: false });
    expect(balanceAfterDeposits(w, [{ vatBp: 0, baseCents: 2000, vatCents: 0 }], false)).toMatchObject({ totalHtCents: 6500, totalTtcCents: 6500, byRate: [] });
    expect(balanceAfterDeposits(w, [{ vatBp: 0, baseCents: 9000, vatCents: 0 }], false)).toEqual({ error: "ACOMPTES_SUPERIEURS", vatBp: 0 });
  });
  it("addition des déductions par taux", () => {
    expect(sumByRate([[{ vatBp: 2000, baseCents: 1, vatCents: 2 }], [{ vatBp: 2000, baseCents: 3, vatCents: 4 }, { vatBp: 1000, baseCents: 5, vatCents: 0 }]])).toEqual([
      { vatBp: 2000, baseCents: 4, vatCents: 6 },
      { vatBp: 1000, baseCents: 5, vatCents: 0 },
    ]);
  });

  it("propriété : sur 500 devis aléatoires, acomptes + solde = travaux au centime, par taux", () => {
    let seed = 42;
    const rnd = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    const RATES = [2000, 1000, 550, 210];
    for (let k = 0; k < 500; k++) {
      const lines = Array.from({ length: 1 + rnd(5) }, () => ({ qtyMilli: 1000 * (1 + rnd(9)), unitPriceCents: 1 + rnd(200_000), vatBp: RATES[rnd(4)]! }));
      const w = documentTotals(lines, { chargesVat: true });
      const weights = w.byRate.map((r) => ({ vatBp: r.vatBp, weightCents: r.baseCents + r.vatCents }));
      let remaining = w.totalTtcCents;
      const deposits: RateTotal[][] = [];
      for (let d = 0; d < 1 + rnd(3) && remaining > 0; d++) {
        const amount = 1 + rnd(Math.max(1, Math.floor(remaining / 2)));
        deposits.push(splitDeposit(amount, weights, true).byRate);
        remaining -= amount;
      }
      const bal = balanceAfterDeposits(w, sumByRate(deposits), true);
      if ("error" in bal) throw new Error(`devis ${k} : ${bal.error}`);
      const total = sumByRate([bal.byRate, ...deposits]);
      for (const r of w.byRate) expect(total.find((t) => t.vatBp === r.vatBp), `devis ${k}`).toEqual(r);
      expect(bal.totalTtcCents + deposits.reduce((s, d) => s + ttcOf(d), 0)).toBe(w.totalTtcCents);
    }
  });
});

describe("acomptes répartis sur le reste du devis (jamais de solde négatif)", () => {
  it("30 % puis le reste, deux taux : le solde tombe à 0 € exactement", () => {
    const w = documentTotals(
      [
        { qtyMilli: 1000, unitPriceCents: 33_333, vatBp: 2000 },
        { qtyMilli: 1000, unitPriceCents: 11_111, vatBp: 550 },
      ],
      { chargesVat: true },
    );
    const first = splitDepositOnRest(depositAmountCents("POURCENTAGE", 3000, { totalTtcCents: w.totalTtcCents, depositCents: null })!, w.byRate, [])!;
    const rest = w.totalTtcCents - first.totalTtcCents;
    const second = splitDepositOnRest(rest, w.byRate, first.byRate)!;
    expect(second.totalTtcCents).toBe(rest);
    const bal = balanceAfterDeposits(w, sumByRate([first.byRate, second.byRate]), true);
    expect(bal).toMatchObject({ totalHtCents: 0, totalVatCents: 0, totalTtcCents: 0, byRate: [] });
  });
  it("100,03 € HT à 20 % : 30 % puis le reste ne laisse plus un solde refusé (cas trouvé par la revue)", () => {
    for (const vatBp of [2000, 1000, 550]) {
      for (let p = 10_000; p < 12_000; p++) {
        const w = documentTotals([{ qtyMilli: 1000, unitPriceCents: p, vatBp }], { chargesVat: true });
        const a = depositAmountCents("POURCENTAGE", 3000, { totalTtcCents: w.totalTtcCents, depositCents: null })!;
        const d1 = splitDepositOnRest(a, w.byRate, [])!;
        const d2 = splitDepositOnRest(w.totalTtcCents - a, w.byRate, d1.byRate)!;
        const bal = balanceAfterDeposits(w, sumByRate([d1.byRate, d2.byRate]), true);
        expect(bal, `${vatBp}:${p}`).toMatchObject({ totalTtcCents: 0 });
      }
    }
  });
  it("montant supérieur au reste ou taux inconnu des travaux : null (repli sur la répartition simple)", () => {
    const works = [{ vatBp: 2000, baseCents: 1000, vatCents: 200 }];
    expect(splitDepositOnRest(1201, works, [])).toBeNull();
    expect(splitDepositOnRest(100, works, [{ vatBp: 1000, baseCents: 10, vatCents: 1 }])).toBeNull();
  });
  it("propriété : 500 devis, acomptes jusqu'à 100 % (30 % + reste, plusieurs taux) → solde jamais refusé, somme exacte", () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    const RATES = [2000, 1000, 550, 210];
    for (let k = 0; k < 500; k++) {
      const lines = Array.from({ length: 1 + rnd(5) }, () => ({ qtyMilli: 1000 * (1 + rnd(9)), unitPriceCents: 1 + rnd(200_000), vatBp: RATES[rnd(4)]! }));
      const w = documentTotals(lines, { chargesVat: true });
      const deposits: RateTotal[][] = [];
      let remaining = w.totalTtcCents;
      const steps = 1 + rnd(4);
      for (let d = 0; d < steps && remaining > 0; d++) {
        const amount = d === steps - 1 ? remaining : depositAmountCents("POURCENTAGE", 1 + rnd(4000), { totalTtcCents: w.totalTtcCents, depositCents: null })!;
        if (amount <= 0 || amount > remaining) continue;
        const dep = splitDepositOnRest(amount, w.byRate, sumByRate(deposits));
        expect(dep, `devis ${k}`).not.toBeNull();
        expect(dep!.totalTtcCents).toBe(amount);
        deposits.push(dep!.byRate);
        remaining -= amount;
      }
      const bal = balanceAfterDeposits(w, sumByRate(deposits), true);
      if ("error" in bal) throw new Error(`devis ${k} : ${bal.error}`);
      const total = sumByRate([bal.byRate, ...deposits]);
      for (const r of w.byRate) expect(total.find((t) => t.vatBp === r.vatBp), `devis ${k}`).toEqual(r);
      if (remaining === 0) expect(bal.totalTtcCents, `devis ${k}`).toBe(0);
    }
  });
});

describe("libellé de la ligne d'acompte", () => {
  it("pourcentage, montant, plusieurs taux", () => {
    expect(depositLineLabel({ percentBp: 3000, quoteNumber: "D-2026-0001", vatBp: 2000, multiRate: false })).toBe("Acompte de 30 % sur le devis D-2026-0001");
    expect(depositLineLabel({ percentBp: 3350, quoteNumber: "D-2026-0001", vatBp: 2000, multiRate: false })).toBe("Acompte de 33,5 % sur le devis D-2026-0001");
    expect(depositLineLabel({ percentBp: null, quoteNumber: "D-2026-0001", vatBp: 550, multiRate: true })).toBe("Acompte sur le devis D-2026-0001 (TVA 5,5 %)");
  });
});
