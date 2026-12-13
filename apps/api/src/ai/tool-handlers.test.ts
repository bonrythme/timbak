import { describe, expect, it } from "vitest";
import { DEMO_DRAFT_EMAIL } from "./tasks.js";
import { toolHandlers, type ToolCapabilities } from "./tool-handlers.js";

const caps = (rows: Awaited<ReturnType<ToolCapabilities["readSellableStock"]>>): ToolCapabilities => ({
  draftAction: async () => ({ actionId: "x" }),
  readSellableStock: async () => rows,
});

describe("get_sellable_stock", () => {
  it("renvoie nom, unité, disponible et état ; jamais de prix", async () => {
    const out = await toolHandlers.get_sellable_stock!(
      { query: "colle" },
      caps([
        { label: "Sac de colle C2", unit: "PIECE", level: { physicalMilli: 2_000, reservedMilli: 5_000 }, unitPriceCents: 1_490, purchasePriceCents: 900 } as never,
        { label: "Colle carrelage", unit: "KG", level: { physicalMilli: 12_500, reservedMilli: 0 } },
      ]),
    );
    expect(out).toEqual({
      articles: [
        { nom: "Sac de colle C2", disponible: "-3 pièces", etat: "à commander : 3 pièces" },
        { nom: "Colle carrelage", disponible: "12,5 kg", etat: "disponible" },
      ],
    });
    expect(JSON.stringify(out)).not.toMatch(/prix|price|cents|1490|900/i);
  });

  it("aucune tâche existante ne l'autorise encore (la dictée de devis le fera en T2.2)", () => {
    for (const t of [DEMO_DRAFT_EMAIL]) expect(t.allowedTools).not.toContain("get_sellable_stock");
  });
});
