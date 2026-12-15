import { appDb, ownerDb } from "@timbak/db/testing";
import { afterAll, describe, expect, it } from "vitest";
import { outgoingServer, readyOrg, req, type OutT } from "../einvoice/outgoing-test-support.js";

/* T3.2 étape 1 (ADR-039) — brouillons de devis envoyés par un appareil (hors ligne puis synchronisés). */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const line = (label: string) => ({ catalogItemId: null, label, unit: "HEURE", qtyMilli: 1_000, unitPriceCents: 4_500, vatCategory: "NORMAL" });
const draft = (label: string, clientId: string | null = null) => ({ clientId, site: null, note: null, validityDays: 30, depositBp: null, lines: [line(label)] });
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

async function setup() {
  const t = outgoingServer(app.db);
  t.clock.now = new Date();
  const a = await readyOrg(t, owner, { connect: false });
  const clientId = (await req(t, "POST", "/clients", a.token, { name: "Mme Payet", email: "payet@exemple.fr", phone: null, addressLine1: "1 chemin", addressLine2: null, postalCode: "97410", city: "Saint-Pierre" })).json().id as string;
  return { t, ...a, clientId };
}
const labels = (body: { lines: { label: string }[] }) => body.lines.map((l) => l.label);

describe("devis faits sur un appareil", () => {
  it("même localDraftId deux fois → 201 puis 200, même devis, 2e contenu enregistré ; heure du serveur dans la réponse", async () => {
    const { t, token, clientId } = await setup();
    const localDraftId = crypto.randomUUID();
    const first = await req(t, "POST", "/quotes", token, { ...draft("Pose", clientId), localDraftId, editedAt: iso(-60_000), baseEditedAt: null });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ localDraftId, status: "BROUILLON" });
    expect(typeof first.json().serverTime).toBe("string");
    const second = await req(t, "POST", "/quotes", token, { ...draft("Pose et dépose", clientId), localDraftId, editedAt: iso(-1_000), baseEditedAt: first.json().editedAt });
    expect(second.statusCode).toBe(200);
    expect(second.json().id).toBe(first.json().id);
    expect(labels(second.json())).toEqual(["Pose et dépose"]);
  });

  it("rejeu sur un devis signé → 409 PAS_UN_BROUILLON ; PUT sur devis signé → 409", async () => {
    const { t, token, clientId } = await setup();
    const localDraftId = crypto.randomUUID();
    const q = (await req(t, "POST", "/quotes", token, { ...draft("Pose", clientId), localDraftId, editedAt: iso(-60_000), baseEditedAt: null })).json();
    const signed = await req(t, "POST", `/quotes/${q.id}/sign`, token, { updatedAt: q.updatedAt, totalTtcCents: q.totalTtcCents });
    expect(signed.statusCode).toBe(200);
    const replay = await req(t, "POST", "/quotes", token, { ...draft("Autre", clientId), localDraftId, editedAt: iso(0), baseEditedAt: q.editedAt });
    expect([replay.statusCode, replay.json().error]).toEqual([409, "PAS_UN_BROUILLON"]);
    const put = await req(t, "PUT", `/quotes/${q.id}`, token, { ...draft("Autre", clientId), editedAt: iso(0), baseEditedAt: q.editedAt });
    expect([put.statusCode, put.json().error]).toEqual([409, "PAS_UN_BROUILLON"]);
  });

  it("abandonné puis renvoyé → 409 BROUILLON_ABANDONNE", async () => {
    const { t, token } = await setup();
    const localDraftId = crypto.randomUUID();
    const q = (await req(t, "POST", "/quotes", token, { ...draft("Pose"), localDraftId, editedAt: iso(-60_000), baseEditedAt: null })).json();
    expect((await req(t, "POST", `/quotes/${q.id}/discard`, token)).statusCode).toBe(204);
    const r = await req(t, "POST", "/quotes", token, { ...draft("Pose"), localDraftId, editedAt: iso(0), baseEditedAt: null });
    expect([r.statusCode, r.json().error]).toEqual([409, "BROUILLON_ABANDONNE"]);
  });

  it("PUT plus ancien sans version de départ, ou sur une version jamais vue → 409 VERSION_PLUS_RECENTE, contenu inchangé", async () => {
    const { t, token } = await setup();
    const q = (await req(t, "POST", "/quotes", token, { ...draft("v1"), localDraftId: crypto.randomUUID(), editedAt: iso(-60_000), baseEditedAt: null })).json();
    const old = await req(t, "PUT", `/quotes/${q.id}`, token, { ...draft("ancien"), editedAt: iso(-120_000), baseEditedAt: null });
    expect([old.statusCode, old.json().error]).toEqual([409, "VERSION_PLUS_RECENTE"]);
    const unseen = await req(t, "PUT", `/quotes/${q.id}`, token, { ...draft("jamais vu"), editedAt: iso(0), baseEditedAt: iso(-3_600_000) });
    expect([unseen.statusCode, unseen.json().error]).toEqual([409, "VERSION_PLUS_RECENTE"]);
    expect(labels((await req(t, "GET", `/quotes/${q.id}`, token)).json())).toEqual(["v1"]);
    const ok = await req(t, "PUT", `/quotes/${q.id}`, token, { ...draft("v2"), editedAt: iso(0), baseEditedAt: q.editedAt });
    expect(ok.statusCode).toBe(200);
    expect(labels(ok.json())).toEqual(["v2"]);
    // L'écran en ligne garde son contrat (sans heure) : dernier enregistrement gagnant.
    const online = await req(t, "PUT", `/quotes/${q.id}`, token, draft("v3"));
    expect(online.statusCode).toBe(200);
  });

  it("le salarié ne crée pas de devis, même depuis un appareil (403)", async () => {
    const { t, token } = await setup();
    const r = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json() as { code: string };
    const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
    const res = await req(t, "POST", "/quotes", field, { ...draft("Pose"), localDraftId: crypto.randomUUID(), editedAt: iso(0), baseEditedAt: null });
    expect(res.statusCode).toBe(403);
  });
});

export type { OutT };
