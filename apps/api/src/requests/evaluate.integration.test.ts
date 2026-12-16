import { createCatalogItem, createClient, insertClientRequest, organizationTaxSettings, putWorkTime, recordStockMovement, setCatalogItemArchived, withOrgContext, type NewClientRequest, type Tx } from "@timbak/db";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "@timbak/db/testing";
import { afterAll, describe, expect, it } from "vitest";
import { evaluateRequest } from "./evaluate.js";

/* T4.1 étape 2 (ADR-045) — couleur d'une demande calculée par le code : lignes, stock, créneaux, client reconnu. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

// Mercredi 16/12/2026, 7 h à Paris.
const NOW = new Date("2026-12-16T06:00:00Z");
const as = <T,>(o: SeededOrg, fn: (tx: Tx) => Promise<T>) => withOrgContext(app.db, { orgId: o.orgId, userId: o.adminId, role: "ADMIN" }, fn);

async function setup(label: string, o: { reunion?: boolean; stock?: number; restockDays?: number | null } = {}) {
  const org = await seedOrg(owner, label);
  if (o.reunion)
    await owner.db.insert(organizationTaxSettings).values({ organizationId: org.orgId, territory: "REUNION", isMicro: true, microActivity: "SERVICES_BIC", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2020-01-01", chargesVat: "NO", declarationPeriod: "MENSUELLE", confirmedRates: [], confirmedBy: org.adminId });
  return as(org, async (tx) => {
    await putWorkTime(tx, { workDays: ["MON", "TUE", "WED", "THU", "FRI"], workHours: { start: "08:00", end: "17:00" } }, { userId: org.adminId, now: NOW });
    const tile = await createCatalogItem(tx, { kind: "ARTICLE", label: "Carrelage", reference: null, unit: "M2", unitPriceCents: 2500, vatCategory: "NORMAL", purchasePriceCents: null, onRequestLink: true, restockDays: o.restockDays ?? null }, org.adminId);
    const pose = await createCatalogItem(tx, { kind: "PRESTATION", label: "Pose", reference: null, unit: "HEURE", unitPriceCents: 4500, vatCategory: "NORMAL", purchasePriceCents: null, onRequestLink: true }, org.adminId);
    if (!("id" in tile) || !("id" in pose)) throw new Error("catalogue");
    if ((o.stock ?? 50) > 0) await recordStockMovement(tx, { itemId: tile.id, kind: "RECEPTION", qtyMilli: (o.stock ?? 50) * 1000 });
    return { org, tile: tile.id, pose: pose.id };
  });
}

const request = (form: { items: { itemId: string; qty: string }[]; other: string | null }, over: Partial<NewClientRequest> = {}): NewClientRequest => ({
  source: "LIEN",
  receivedAt: NOW,
  contact: { name: "Mme Payet", email: null, phone: "06 12 34 56 78", address: null },
  wanted: "",
  form,
  wishedKind: "ASAP",
  wishedDate: null,
  wishedFrom: "2026-12-16",
  wishedTo: "2026-12-30",
  readingState: "LUE",
  ...over,
});

describe("evaluateRequest", () => {
  it("formulaire en stock, horaires connus → prête, créneau en heure locale ; délai de prévenance respecté", async () => {
    const { org, tile, pose } = await setup("EvalVert");
    const { id } = await as(org, (tx) => insertClientRequest(tx, request({ items: [{ itemId: tile, qty: "10" }, { itemId: pose, qty: "2" }], other: null })));
    const ev = await as(org, (tx) => evaluateRequest(tx, id, NOW));
    expect(ev?.result.light).toBe("VERT");
    // Délai de prévenance d'1 jour travaillé : jeudi 17 dès l'ouverture, 2 h de pose.
    expect(ev?.detail.slot).toEqual({ date: "2026-12-17", debut: "08:00", fin: "10:00" });
    expect(ev?.detail.lines.map((l) => [l.label, l.qtyMilli])).toEqual([
      ["Carrelage", 10_000],
      ["Pose", 2_000],
    ]);
  });

  it("La Réunion : même règle, à l'heure de La Réunion", async () => {
    const { org, tile } = await setup("EvalReunion", { reunion: true });
    const { id } = await as(org, (tx) => insertClientRequest(tx, request({ items: [{ itemId: tile, qty: "1" }], other: null })));
    const ev = await as(org, (tx) => evaluateRequest(tx, id, NOW));
    expect(ev?.detail.slot).toEqual({ date: "2026-12-17", debut: "08:00", fin: "09:00" });
  });

  it("article en rupture avec délai → avec délai, créneau après le délai ; sans délai → délai inconnu", async () => {
    const a = await setup("EvalStock", { stock: 0, restockDays: 7 });
    const r1 = await as(a.org, (tx) => insertClientRequest(tx, request({ items: [{ itemId: a.tile, qty: "4" }], other: null })));
    const ev1 = await as(a.org, (tx) => evaluateRequest(tx, r1.id, NOW));
    expect(ev1?.result).toMatchObject({ light: "ORANGE", reason: "STOCK", restockKnown: true });
    expect(ev1?.detail.slot?.date).toBe("2026-12-23");
    const b = await setup("EvalStock2", { stock: 0 });
    const r2 = await as(b.org, (tx) => insertClientRequest(tx, request({ items: [{ itemId: b.tile, qty: "4" }], other: null })));
    const ev2 = await as(b.org, (tx) => evaluateRequest(tx, r2.id, NOW));
    expect(ev2?.result).toMatchObject({ light: "ORANGE", reason: "STOCK", restockKnown: false, slot: null });
  });

  it("article retiré du lien ou archivé → à préciser ; demande à lire → pas de couleur", async () => {
    const { org, tile, pose } = await setup("EvalArch");
    await as(org, (tx) => setCatalogItemArchived(tx, pose, true));
    const { id } = await as(org, (tx) => insertClientRequest(tx, request({ items: [{ itemId: tile, qty: "1" }, { itemId: pose, qty: "1" }], other: null })));
    expect((await as(org, (tx) => evaluateRequest(tx, id, NOW)))?.result).toEqual({ light: "ROUGE", reason: "NON_RELIE" });
    const toRead = await as(org, (tx) => insertClientRequest(tx, request({ items: [], other: null }, { source: "COLLE", form: null, wanted: "Bonjour", readingState: "A_LIRE" })));
    expect(await as(org, (tx) => evaluateRequest(tx, toRead.id, NOW))).toBeNull();
  });

  it("demande reçue il y a 5 jours : nouveau créneau, jamais un créneau passé ; client reconnu au même numéro", async () => {
    const { org, tile } = await setup("EvalOld");
    const client = await as(org, (tx) => createClient(tx, { name: "Mme Payet", email: null, phone: "+33 6 12 34 56 78" } as never, org.adminId));
    const { id } = await as(org, (tx) => insertClientRequest(tx, request({ items: [{ itemId: tile, qty: "1" }], other: null }, { receivedAt: new Date("2026-12-11T06:00:00Z"), wishedFrom: "2026-12-11", wishedTo: "2026-12-25" })));
    const ev = await as(org, (tx) => evaluateRequest(tx, id, NOW));
    expect(ev?.detail.slot?.date).toBe("2026-12-17");
    const [row] = await owner.db.execute<{ client_id: string }>(`select client_id from client_requests where id = '${id}'` as never);
    expect(row?.client_id).toBe(client.id);
  });

  it("3 jours de pose cherchent une journée libre entière", async () => {
    const org = await seedOrg(owner, "EvalDays");
    const item = await as(org, async (tx) => {
      await putWorkTime(tx, { workDays: ["MON", "TUE", "WED", "THU", "FRI"], workHours: { start: "08:00", end: "17:00" } }, { userId: org.adminId, now: NOW });
      const r = await createCatalogItem(tx, { kind: "PRESTATION", label: "Chantier", reference: null, unit: "JOUR", unitPriceCents: 40000, vatCategory: "NORMAL", purchasePriceCents: null, onRequestLink: true }, org.adminId);
      if (!("id" in r)) throw new Error("catalogue");
      return r.id;
    });
    const { id } = await as(org, (tx) => insertClientRequest(tx, request({ items: [{ itemId: item, qty: "3" }], other: null })));
    const ev = await as(org, (tx) => evaluateRequest(tx, id, NOW));
    // Première journée libre entière après le délai de prévenance : jeudi 17.
    expect(ev?.detail.slot).toEqual({ date: "2026-12-17", debut: "08:00", fin: "17:00" });
  });
});
