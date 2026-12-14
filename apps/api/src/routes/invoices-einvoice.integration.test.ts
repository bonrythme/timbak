import { appDb, ownerDb } from "@timbak/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { draftInvoice, outgoingServer, readyOrg, req, seenOf, type OutT } from "../einvoice/outgoing-test-support.js";
import type { PlatformTokens } from "../providers/einvoice.js";

/*
 * T2.4 étape 3b (ADR-033) — émission d'une facture à un client pro inscrit à l'annuaire : vérification à blanc sans
 * numéro consommé, dépôt mis en file dans la transaction d'émission, annuaire lu hors transaction, panne → « pas
 * envoyée » puis envoi à la main. Dirigeant seulement.
 */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});
type T = OutT;
const server = () => outgoingServer(app.db);
const ready = (t: T, o: { connect?: boolean; clientSiren?: string | null } = {}) => readyOrg(t, owner, o);
const draft = draftInvoice;
const outgoingRows = (invoiceId: string) =>
  owner.db.execute<{ id: string; state: string; failure: string | null }>(sql`select id, state, failure from einvoice_outgoing where invoice_id = ${invoiceId} order by requested_at`);

/** Faux fournisseur qui note tout appel fait pendant qu'une facture ou le compteur de l'entreprise est verrouillé. */
function watchLocks(t: T, orgId: string) {
  const seen: string[] = [];
  const probe = async (what: string) => {
    try {
      await owner.db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '50ms'`);
        await tx.execute(sql`select id from invoices where organization_id = ${orgId} for update`);
        await tx.execute(sql`select 1 from invoice_counters where organization_id = ${orgId} for update`);
      });
    } catch {
      seen.push(what);
    }
  };
  const p = t.platform;
  const da = p.directoryActive.bind(p);
  const va = p.validate.bind(p);
  p.directoryActive = async (tk: PlatformTokens, s: string) => {
    await probe("directoryActive");
    return da(tk, s);
  };
  p.validate = async (tk: PlatformTokens, en: unknown, pdf: Uint8Array) => {
    await probe("validate");
    return va(tk, en, pdf);
  };
  return seen;
}

describe("émission et envoi par la plateforme", () => {
  it("vérification à blanc : plateforme, aucun numéro consommé ; émission → dépôt mis en file ; aucun appel sous verrou", async () => {
    const t = server();
    const a = await ready(t);
    const locked = watchLocks(t, a.orgId);
    const d = await draft(t, a.token, a.clientId);
    const check = await req(t, "POST", `/invoices/${d.id}/einvoice-check`, a.token, seenOf(d));
    expect(check.statusCode).toBe(200);
    expect(check.json()).toEqual({ route: "PLATEFORME", problems: [], outsideDirectory: false });
    expect((await req(t, "GET", `/invoices/${d.id}`, a.token)).json()).toMatchObject({ status: "BROUILLON", number: null });
    const issued = await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d));
    expect(issued.json()).toMatchObject({ status: "EMISE", number: "F-2026-0001" });
    const rows = await outgoingRows(d.id);
    expect(rows.map((r) => r.state)).toEqual(["EN_ATTENTE"]);
    expect(t.queue.deposits).toEqual([{ orgId: a.orgId, outgoingId: rows[0]!.id }]);
    expect(locked).toEqual([]);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice/send`, a.token)).json()).toEqual({ error: "EN_COURS" });
  });

  it("vérification refusée : raisons en clair, rien d'émis ; plateforme en panne → à vérifier, émission permise", async () => {
    const t = server();
    const a = await ready(t);
    const d = await draft(t, a.token, a.clientId);
    t.platform.rejectNext(["[BR-CO-15] Invoice total amount with VAT = total without VAT + VAT", "[BR-FR-10] legal registration identifier"]);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice-check`, a.token, seenOf(d))).json()).toEqual({
      route: "PLATEFORME",
      outsideDirectory: false,
      problems: ["Les totaux de la facture ne tombent pas juste.", "Le numéro SIREN du client n'est pas reconnu."],
    });
    // Refus sans message lisible : toujours une raison, jamais « Elle partira ».
    t.platform.rejectNext([]);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice-check`, a.token, seenOf(d))).json().problems).toEqual(["Une information obligatoire manque ou est mal écrite."]);
    t.platform.failNext("validate", "INDISPONIBLE");
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice-check`, a.token, seenOf(d))).json()).toEqual({ route: "A_VERIFIER", problems: [], outsideDirectory: false });
    // Toujours le premier numéro : les essais n'ont rien consommé.
    expect((await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d))).json()).toMatchObject({ number: "F-2026-0001" });
  });

  it("client hors annuaire ou particulier → par email, rien en file ; non branché → email", async () => {
    const t = server();
    const a = await ready(t);
    t.platform.inactiveSirens.add("404833048");
    const d = await draft(t, a.token, a.clientId);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice-check`, a.token, seenOf(d))).json()).toEqual({ route: "EMAIL", problems: [], outsideDirectory: true });
    await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d));
    expect(await outgoingRows(d.id)).toHaveLength(0);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice/send`, a.token)).json()).toEqual({ error: "CLIENT_HORS_ANNUAIRE" });

    const b = await ready(t, { clientSiren: null });
    const d2 = await draft(t, b.token, b.clientId);
    expect((await req(t, "POST", `/invoices/${d2.id}/einvoice-check`, b.token, seenOf(d2))).json()).toEqual({ route: "EMAIL", problems: [], outsideDirectory: false });

    const c = await ready(t, { connect: false });
    const d3 = await draft(t, c.token, c.clientId);
    expect((await req(t, "POST", `/invoices/${d3.id}/einvoice-check`, c.token, seenOf(d3))).json()).toEqual({ route: "EMAIL", problems: [], outsideDirectory: false });
    await req(t, "POST", `/invoices/${d3.id}/issue`, c.token, seenOf(d3));
    expect((await req(t, "POST", `/invoices/${d3.id}/einvoice/send`, c.token)).json()).toEqual({ error: "NON_BRANCHEE" });
    expect(t.platform.calls.validate).toBe(0);
  });

  it("annuaire en panne à l'émission → facture émise, « pas envoyée » ; puis « Envoyer par la plateforme » → en file", async () => {
    const t = server();
    const a = await ready(t);
    const d = await draft(t, a.token, a.clientId);
    t.platform.failNext("directoryActive", "INDISPONIBLE");
    expect((await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d))).json()).toMatchObject({ status: "EMISE" });
    expect((await outgoingRows(d.id)).map((r) => [r.state, r.failure])).toEqual([["PAS_ENVOYEE", "La plateforme n'a pas répondu au moment de l'émission."]]);
    expect(t.queue.deposits).toEqual([]);
    const sent = await req(t, "POST", `/invoices/${d.id}/einvoice/send`, a.token);
    expect(sent.statusCode).toBe(202);
    const rows = await outgoingRows(d.id);
    expect(rows.map((r) => r.state)).toEqual(["PAS_ENVOYEE", "EN_ATTENTE"]);
    expect(t.queue.deposits).toEqual([{ orgId: a.orgId, outgoingId: rows[1]!.id }]);
  });

  it("file injoignable à l'émission : la facture est émise et le dépôt reste en attente (repris à la lecture)", async () => {
    const t = server();
    const a = await ready(t);
    const d = await draft(t, a.token, a.clientId);
    t.queue.failNext();
    const r = await req(t, "POST", `/invoices/${d.id}/issue`, a.token, seenOf(d));
    expect(r.statusCode).toBe(200);
    expect((await outgoingRows(d.id)).map((x) => x.state)).toEqual(["EN_ATTENTE"]);
  });

  it("le salarié reçoit 403 sur les nouvelles routes", async () => {
    const t = server();
    const a = await ready(t);
    const d = await draft(t, a.token, a.clientId);
    const fieldCode = (await req(t, "POST", "/team/field-users", a.token, { displayName: "Léa" })).json().code as string;
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: fieldCode } })).json().token as string;
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice-check`, field, seenOf(d))).statusCode).toBe(403);
    expect((await req(t, "POST", `/invoices/${d.id}/einvoice/send`, field)).statusCode).toBe(403);
  });
});
