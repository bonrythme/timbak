import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, createDraftOnce, deleteDraft, getQuote, saveDraft } from "./quotes.js";
import { withOrgContext, type Tx } from "./org-context.js";
import { appDb, ownerDb, seedQuoteReadyOrg, seedSignedQuote, type SeededOrg } from "./test-helpers.js";
import type { QuoteDraftInput } from "@timbak/shared";

/* T3.2 étape 1 (ADR-039) — brouillons de devis faits hors ligne : idempotents, datés, jamais ressuscités. */
const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;
let clientA: string;

type Role = "ADMIN" | "FIELD" | "SYSTEM";
const as = <T>(o: SeededOrg, role: Role, fn: (tx: Tx) => Promise<T>) =>
  withOrgContext<T>(app.db, { orgId: o.orgId, userId: role === "FIELD" ? o.fieldId : o.adminId, role }, fn);

const input = (label: string, clientId: string | null = null): QuoteDraftInput => ({
  clientId,
  site: null,
  note: null,
  validityDays: 30,
  depositBp: null,
  lines: [{ catalogItemId: null, label, unit: "PIECE", qtyMilli: 1000, unitPriceCents: 10_000, vatCategory: "NORMAL" }],
});
const linesOf = async (o: SeededOrg, id: string) =>
  (await as(o, "ADMIN", (tx) => tx.execute<{ label: string }>(sql`select label from quote_lines where quote_id = ${id} order by position`))).map((r) => r.label);
const editedAt = async (id: string) => new Date((await owner.db.execute<{ e: string }>(sql`select edited_at as e from quotes where id = ${id}`))[0]!.e);
const at = (iso: string) => new Date(iso);

beforeAll(async () => {
  A = await seedQuoteReadyOrg(owner, "OffA");
  B = await seedQuoteReadyOrg(owner, "OffB");
  clientA = (await as(A, "ADMIN", (tx) => createClient(tx, { name: "M. Hoarau", email: null, phone: null, addressLine1: "2 rue", addressLine2: null, postalCode: "97400", city: "Saint-Denis" }, A.adminId))).id;
});
afterAll(async () => {
  await owner.close();
  await app.close();
});

describe("brouillons hors ligne (T3.2)", () => {
  it("même localDraftId deux fois → un seul devis ; le 2e contenu est enregistré", async () => {
    const local = crypto.randomUUID();
    const first = await as(A, "ADMIN", (tx) => createDraftOnce(tx, input("Pose", clientA), A.adminId, { localDraftId: local, editedAt: at("2026-12-15T08:00:00Z"), baseEditedAt: null }));
    expect(first).toMatchObject({ created: true });
    const id = (first as { id: string }).id;
    const base = await editedAt(id);
    const second = await as(A, "ADMIN", (tx) =>
      createDraftOnce(tx, input("Pose et dépose", clientA), A.adminId, { localDraftId: local, editedAt: at("2026-12-15T08:05:00Z"), baseEditedAt: base }),
    );
    expect(second).toEqual({ id, created: false });
    expect(await linesOf(A, id)).toEqual(["Pose et dépose"]);
    const count = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from quote_local_drafts where local_draft_id = ${local}`);
    expect(count[0]!.n).toBe(1);
  });

  it("réponse perdue puis même envoi rejoué (POST puis PUT) → OK, aucune copie, aucun doublon", async () => {
    const local = crypto.randomUUID();
    const t1 = at("2026-12-15T09:00:00Z");
    const r = (await as(A, "ADMIN", (tx) => createDraftOnce(tx, input("Pose"), A.adminId, { localDraftId: local, editedAt: t1, baseEditedAt: null }))) as { id: string };
    // La réponse de création est perdue : l'appareil renvoie exactement la même chose.
    expect(await as(A, "ADMIN", (tx) => createDraftOnce(tx, input("Pose"), A.adminId, { localDraftId: local, editedAt: t1, baseEditedAt: null }))).toEqual({ id: r.id, created: false });
    const base = await editedAt(r.id);
    const t2 = at("2026-12-15T09:05:00Z");
    expect(await as(A, "ADMIN", (tx) => saveDraft(tx, r.id, input("Pose v2"), { editedAt: t2, baseEditedAt: base }))).toBe("OK");
    // La réponse du PUT est perdue : même envoi, même version de départ.
    expect(await as(A, "ADMIN", (tx) => saveDraft(tx, r.id, input("Pose v2"), { editedAt: t2, baseEditedAt: base }))).toBe("OK");
    expect(await linesOf(A, r.id)).toEqual(["Pose v2"]);
  });

  it("version de départ connue mais heure corrigée un peu en arrière (gigue d'écart) → enregistré, jamais de fausse copie", async () => {
    const r = (await as(A, "ADMIN", (tx) => createDraftOnce(tx, input("A1"), A.adminId, { localDraftId: crypto.randomUUID(), editedAt: at("2026-12-14T10:00:00Z"), baseEditedAt: null }))) as { id: string };
    const base = await editedAt(r.id);
    expect(await as(A, "ADMIN", (tx) => saveDraft(tx, r.id, input("A2"), { editedAt: at("2026-12-14T09:59:59Z"), baseEditedAt: base }))).toBe("OK");
    expect(await linesOf(A, r.id)).toEqual(["A2"]);
    expect((await editedAt(r.id)).getTime()).toBeGreaterThan(base.getTime());
  });

  it("le même localDraftId dans une autre entreprise donne un devis distinct, invisible de A", async () => {
    const local = crypto.randomUUID();
    const a = (await as(A, "ADMIN", (tx) => createDraftOnce(tx, input("A"), A.adminId, { localDraftId: local, editedAt: new Date(), baseEditedAt: null }))) as { id: string };
    const b = (await as(B, "ADMIN", (tx) => createDraftOnce(tx, input("B"), B.adminId, { localDraftId: local, editedAt: new Date(), baseEditedAt: null }))) as { id: string };
    expect(a.id).not.toBe(b.id);
    expect(await as(A, "ADMIN", (tx) => getQuote(tx, b.id, "2026-12-15"))).toBeNull();
  });

  it("abandonné puis rejoué → BROUILLON_ABANDONNE, rien n'est recréé", async () => {
    const local = crypto.randomUUID();
    const r = (await as(A, "ADMIN", (tx) => createDraftOnce(tx, input("X"), A.adminId, { localDraftId: local, editedAt: new Date(), baseEditedAt: null }))) as { id: string };
    expect(await as(A, "ADMIN", (tx) => deleteDraft(tx, r.id))).toBe("OK");
    expect(await as(A, "ADMIN", (tx) => createDraftOnce(tx, input("X"), A.adminId, { localDraftId: local, editedAt: new Date(), baseEditedAt: null }))).toEqual({ error: "BROUILLON_ABANDONNE" });
    const left = await owner.db.execute<{ q: string | null; d: Date | null }>(sql`select quote_id as q, discarded_at as d from quote_local_drafts where local_draft_id = ${local}`);
    expect(left[0]!.q).toBeNull();
    expect(left[0]!.d).not.toBeNull();
  });

  it("rejeu sur un devis signé → PAS_UN_BROUILLON", async () => {
    const q = await seedSignedQuote(app, A);
    const local = crypto.randomUUID();
    await owner.db.execute(sql`insert into quote_local_drafts (organization_id, local_draft_id, quote_id) values (${A.orgId}, ${local}, ${q.quoteId})`);
    expect(await as(A, "ADMIN", (tx) => createDraftOnce(tx, input("Y"), A.adminId, { localDraftId: local, editedAt: new Date(), baseEditedAt: null }))).toEqual({ error: "PAS_UN_BROUILLON" });
    expect(await as(A, "ADMIN", (tx) => saveDraft(tx, q.quoteId, input("Y"), { editedAt: new Date(), baseEditedAt: null }))).toBe("PAS_UN_BROUILLON");
  });

  it("saveDraft : plus ancien sans version de départ → VERSION_PLUS_RECENTE ; version jamais vue → VERSION_PLUS_RECENTE ; futur borné à maintenant", async () => {
    const local = crypto.randomUUID();
    const { id } = (await as(A, "ADMIN", (tx) => createDraftOnce(tx, input("v1"), A.adminId, { localDraftId: local, editedAt: at("2026-12-15T08:00:00Z"), baseEditedAt: null }))) as { id: string };
    const base = await editedAt(id);
    expect(await as(A, "ADMIN", (tx) => saveDraft(tx, id, input("ancien"), { editedAt: at("2026-12-15T07:00:00Z"), baseEditedAt: null }))).toBe("VERSION_PLUS_RECENTE");
    expect(await linesOf(A, id)).toEqual(["v1"]);
    expect(await as(A, "ADMIN", (tx) => saveDraft(tx, id, input("jamais vu"), { editedAt: at("2026-12-15T09:00:00Z"), baseEditedAt: at("2026-12-15T06:00:00Z") }))).toBe("VERSION_PLUS_RECENTE");
    expect(await linesOf(A, id)).toEqual(["v1"]);
    const before = Date.now();
    expect(await as(A, "ADMIN", (tx) => saveDraft(tx, id, input("futur"), { editedAt: at("2099-01-01T00:00:00Z"), baseEditedAt: base }))).toBe("OK");
    expect(await linesOf(A, id)).toEqual(["futur"]);
    const e = (await editedAt(id)).getTime();
    expect(e).toBeGreaterThanOrEqual(before - 5_000);
    expect(e).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  it("quote_local_drafts : salarié et autre entreprise ne voient rien", async () => {
    const local = crypto.randomUUID();
    await as(A, "ADMIN", (tx) => createDraftOnce(tx, input("Z"), A.adminId, { localDraftId: local, editedAt: new Date(), baseEditedAt: null }));
    const q = sql`select local_draft_id from quote_local_drafts where local_draft_id = ${local}`;
    expect((await as(A, "ADMIN", (tx) => tx.execute(q))).length).toBe(1);
    expect((await as(A, "FIELD", (tx) => tx.execute(q))).length).toBe(0);
    expect((await as(B, "ADMIN", (tx) => tx.execute(q))).length).toBe(0);
    await expect(as(A, "FIELD", (tx) => tx.execute(sql`insert into quote_local_drafts (organization_id, local_draft_id) values (${A.orgId}, ${crypto.randomUUID()})`))).rejects.toThrow();
  });
});
