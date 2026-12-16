import { describe, expect, it } from "vitest";
import { DEMO_DRAFT_EMAIL } from "./tasks.js";
import { toolHandlers, type ToolCapabilities } from "./tool-handlers.js";

const caps = (rows: Awaited<ReturnType<ToolCapabilities["readSellableStock"]>>): ToolCapabilities => ({
  draftAction: async () => ({ actionId: "x" }),
  readSellableStock: async () => rows,
  readFreeSlots: async () => ({ territory: "REUNION", slots: [] }),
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

describe("get_available_slots", () => {
  it("créneaux en heure locale (fuseau du territoire), lecture seule, arguments revalidés", async () => {
    const seen: unknown[] = [];
    const c: ToolCapabilities = {
      ...caps([]),
      readFreeSlots: async (q) => {
        seen.push(q);
        return { territory: "REUNION", slots: [{ start: new Date("2026-12-17T04:30:00Z"), end: new Date("2026-12-17T06:00:00Z") }] };
      },
    };
    expect(await toolHandlers.get_available_slots!({ from: "2026-12-15", to: "2026-12-20", durationMinutes: 90 }, c)).toEqual({ creneaux: [{ date: "2026-12-17", debut: "08:30", fin: "10:00" }] });
    expect(seen).toEqual([{ from: "2026-12-15", to: "2026-12-20", durationMinutes: 90 }]);
    await expect(toolHandlers.get_available_slots!({ from: "2026-12-15", to: "2027-03-01", durationMinutes: 90 }, c)).rejects.toThrow();
    expect(seen).toHaveLength(1);
  });
});
