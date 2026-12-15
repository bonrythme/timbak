import { createHash } from "node:crypto";
import { organizations } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { linkToken, tokenHash } from "../folders/depot-link.js";
import { testServer } from "../test-support.js";

/* T3.3 étape 2 (ADR-042) — routes du dirigeant : modèles, dossiers, décisions, fichiers, lien de dépôt. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const DEPOT = { publicUrl: "https://depot.exemple.fr", secret: Buffer.alloc(32, 7), keyVersion: 1 };
type T = ReturnType<typeof testServer>;
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string | null, payload?: object) =>
  t.server.inject({ method, url, headers: token ? auth(token) : {}, ...(payload ? { payload } : {}) });

async function newAdmin(t: T, o: { identity?: boolean } = {}) {
  const email = `dossiers-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  if (o.identity !== false) {
    await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", siret: "99900000100019" }).where(eq(organizations.id, orgId));
  }
  return { token, orgId, userId: me.user.id as string };
}
async function newField(t: T, admin: string) {
  const code = (await req(t, "POST", "/team/field-users", admin, { displayName: "Léa" })).json().code as string;
  return (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code } })).json().token as string;
}
async function newClient(t: T, token: string): Promise<string> {
  return (await req(t, "POST", "/clients", token, { name: "Mme Payet", email: "payet@exemple.fr", phone: null, addressLine1: null, addressLine2: null, postalCode: null, city: null })).json().id as string;
}
const item = (label: string) => ({ label, instructions: "Lisible, de moins de 3 mois", accept: "LES_DEUX", checks: ["LISIBLE"] });

async function setup(t: T) {
  const a = await newAdmin(t);
  const clientId = await newClient(t, a.token);
  const list = (await req(t, "POST", "/piece-lists", a.token, { name: "Aide rénovation", items: [item("Facture"), item("Photo avant")], catalogItemIds: [] })).json();
  const folder = (await req(t, "POST", "/folders", a.token, { clientId, listIds: [list.id] })).json();
  return { a, clientId, list, folder };
}

async function depositAs(orgId: string, folderId: string, pieceId: string) {
  // Dépôt simulé directement en base (la page publique arrive à la tâche 6).
  const [l] = await owner.db.execute<{ id: string }>(sql`select id from folder_links where folder_id = ${folderId} and revoked_at is null`);
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3, 0xff, 0xd9]);
  const [f] = await owner.db.execute<{ id: string }>(sql`insert into folder_files (organization_id, piece_id, seq, source, mime, byte_size, sha256, link_id)
    values (${orgId}, ${pieceId}, (select coalesce(max(seq), 0) + 1 from folder_files where piece_id = ${pieceId}), 'CLIENT', 'image/jpeg', ${bytes.length}, ${createHash("sha256").update(bytes).digest("hex")}, ${l?.id ?? null}) returning id`);
  await owner.db.execute(sql`insert into folder_file_contents (file_id, organization_id, content) values (${f!.id}, ${orgId}, ${bytes})`);
  await owner.db.execute(sql`update folder_pieces set status = 'RECUE' where id = ${pieceId}`);
  return f!.id;
}

describe("routes des dossiers (dirigeant)", () => {
  it("parcours : modèle, dossier, lien copié, dépôt, fichier lu, accepter, faire refaire, ranger", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { a, folder, list } = await setup(t);
    expect((await req(t, "GET", "/piece-lists", a.token)).json().map((l: { id: string }) => l.id)).toContain(list.id);
    expect(folder).toMatchObject({ title: "Aide rénovation", state: "A_COMPLETER", link: null });
    expect(folder.pieces.map((p: { label: string }) => p.label)).toEqual(["Facture", "Photo avant"]);
    expect((await req(t, "POST", `/folders/${folder.id}/link`, a.token)).statusCode).toBe(201);
    const copied = await req(t, "GET", `/folders/${folder.id}/link`, a.token);
    expect(copied.statusCode).toBe(200);
    const url = copied.json().url as string;
    expect(url).toMatch(/^https:\/\/depot\.exemple\.fr\/depot#[A-Za-z0-9_-]{43}$/);
    const token = url.split("#")[1]!;
    const [row] = await owner.db.execute<{ token_sha256: string; shared: boolean }>(sql`
      select l.token_sha256, f.first_link_shared_at is not null as shared from folder_links l join folders f on f.id = l.folder_id where l.folder_id = ${folder.id} and l.revoked_at is null`);
    expect(row).toEqual({ token_sha256: tokenHash(token), shared: true });
    // Jeton jamais en clair, ni en base ni dans les journaux.
    const dump = await owner.db.execute(sql`select row_to_json(l)::text as j from folder_links l`);
    expect(JSON.stringify(dump)).not.toContain(token);
    const pa = await owner.db.execute(sql`select row_to_json(p)::text as j from pending_actions p`);
    expect(JSON.stringify(pa)).not.toContain(token);
    expect(t.logs.join("")).not.toContain(token);

    const piece = folder.pieces[0].id as string;
    const fileId = await depositAs(a.orgId, folder.id, piece);
    const file = await req(t, "GET", `/folders/${folder.id}/files/${fileId}`, a.token);
    expect(file.statusCode).toBe(200);
    expect(file.headers["x-content-type-options"]).toBe("nosniff");
    expect(file.headers["content-security-policy"]).toBe("sandbox");
    expect(file.headers["cache-control"]).toBe("private, no-store");
    expect(file.headers["content-type"]).toBe("image/jpeg");
    expect(file.headers["content-disposition"]).not.toMatch(/[\r\n"]{2}/);
    expect((await req(t, "POST", `/folders/${folder.id}/pieces/${piece}/decision`, a.token, { decision: "ACCEPTER" })).statusCode).toBe(200);
    expect((await req(t, "GET", `/folders/${folder.id}`, a.token)).json().pieces[0].status).toBe("ACCEPTEE");
    expect((await req(t, "POST", `/folders/${folder.id}/pieces/${piece}/decision`, a.token, { decision: "REFAIRE", reason: "Date illisible" })).statusCode).toBe(200);
    const after = (await req(t, "GET", `/folders/${folder.id}`, a.token)).json();
    expect(after.pieces[0]).toMatchObject({ status: "A_REFAIRE", redoReason: "Date illisible" });
    expect(after.pieces[0].files[0]).toMatchObject({ setAside: true });
    // Effacer le fichier : 410 ensuite.
    expect((await req(t, "POST", `/folders/${folder.id}/files/${fileId}/erase`, a.token)).statusCode).toBe(200);
    expect((await req(t, "GET", `/folders/${folder.id}/files/${fileId}`, a.token)).statusCode).toBe(410);
    expect((await req(t, "POST", `/folders/${folder.id}/archive`, a.token)).statusCode).toBe(200);
    expect((await req(t, "GET", `/folders?archived=1`, a.token)).json().map((f: { id: string }) => f.id)).toContain(folder.id);
    expect((await req(t, "GET", `/folders/${folder.id}/link`, a.token)).statusCode).toBe(404);
  });

  it("accepter couvre seulement ce que le dirigeant a vu : un fichier arrivé entre-temps → 409 FICHIER_NOUVEAU (revue Fable)", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { a, folder } = await setup(t);
    await req(t, "POST", `/folders/${folder.id}/link`, a.token);
    const piece = folder.pieces[0].id as string;
    await depositAs(a.orgId, folder.id, piece);
    await depositAs(a.orgId, folder.id, piece);
    const late = await req(t, "POST", `/folders/${folder.id}/pieces/${piece}/decision`, a.token, { decision: "ACCEPTER", seenSeq: 1 });
    expect(late.statusCode).toBe(409);
    expect(late.json()).toEqual({ error: "FICHIER_NOUVEAU" });
    expect((await req(t, "POST", `/folders/${folder.id}/pieces/${piece}/decision`, a.token, { decision: "ACCEPTER", seenSeq: 2 })).statusCode).toBe(200);
  });

  it("fichier effacé : plus d'avis ni de motif renvoyés (revue Fable)", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { a, folder } = await setup(t);
    await req(t, "POST", `/folders/${folder.id}/link`, a.token);
    const piece = folder.pieces[0].id as string;
    const fileId = await depositAs(a.orgId, folder.id, piece);
    await owner.db.execute(sql`update folder_files set ai_status = 'FAITE', ai_verdict = 'OK', ai_motif = 'Avis d imposition de M. Payet' where id = ${fileId}`);
    expect((await req(t, "POST", `/folders/${folder.id}/files/${fileId}/erase`, a.token)).statusCode).toBe(200);
    const f = (await req(t, "GET", `/folders/${folder.id}`, a.token)).json().pieces[0].files[0];
    expect(f).toMatchObject({ erased: true, aiVerdict: null, aiMotif: null });
  });

  it("renouveler : l'ancien jeton ne correspond plus ; révoquer : plus de lien ; secret changé : « Créez un nouveau lien »", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { a, folder } = await setup(t);
    await req(t, "POST", `/folders/${folder.id}/link`, a.token);
    const first = (await req(t, "GET", `/folders/${folder.id}/link`, a.token)).json().url as string;
    await req(t, "POST", `/folders/${folder.id}/link`, a.token);
    const second = (await req(t, "GET", `/folders/${folder.id}/link`, a.token)).json().url as string;
    expect(second).not.toBe(first);
    const active = await owner.db.execute<{ h: string }>(sql`select token_sha256 as h from folder_links where folder_id = ${folder.id} and revoked_at is null`);
    expect(active.map((x) => x.h)).toEqual([tokenHash(second.split("#")[1]!)]);
    const t2 = testServer(app.db, new Date(), { depot: { ...DEPOT, secret: Buffer.alloc(32, 9) } });
    const stale = await req(t2, "GET", `/folders/${folder.id}/link`, a.token);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe("LIEN_A_REFAIRE");
    expect((await req(t, "POST", `/folders/${folder.id}/link/revoke`, a.token)).statusCode).toBe(200);
    expect((await req(t, "GET", `/folders/${folder.id}/link`, a.token)).statusCode).toBe(404);
    expect(linkToken(DEPOT.secret, "x")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("sans réglage du lien : 409 LIEN_INDISPONIBLE ; identité incomplète : 412 IDENTITE_MANQUANTE", async () => {
    const off = testServer(app.db, new Date());
    const { a, folder } = await setup(off);
    expect((await req(off, "POST", `/folders/${folder.id}/link`, a.token)).json()).toEqual({ error: "LIEN_INDISPONIBLE" });
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const b = await newAdmin(t, { identity: false });
    const c = await newClient(t, b.token);
    const f = (await req(t, "POST", "/folders", b.token, { clientId: c, listIds: [], title: "Dossier" })).json();
    const r = await req(t, "POST", `/folders/${f.id}/link`, b.token);
    expect(r.statusCode).toBe(412);
    expect(r.json()).toEqual({ error: "IDENTITE_MANQUANTE" });
  });

  it("salarié 403, anonyme 401, autre entreprise 404 ; pièce d'un autre dossier 404", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { a, folder } = await setup(t);
    const field = await newField(t, a.token);
    for (const [m, u] of [["GET", "/piece-lists"], ["GET", "/folders"], ["GET", `/folders/${folder.id}`], ["POST", `/folders/${folder.id}/link`]] as const) {
      expect({ u, s: (await req(t, m, u, field)).statusCode }).toEqual({ u, s: 403 });
      expect({ u, s: (await req(t, m, u, null)).statusCode }).toEqual({ u, s: 401 });
    }
    const other = await setup(t);
    expect((await req(t, "GET", `/folders/${folder.id}`, other.a.token)).statusCode).toBe(404);
    expect((await req(t, "POST", `/folders/${folder.id}/archive`, other.a.token)).statusCode).toBe(404);
    // Pièce de l'autre dossier sous l'adresse de ce dossier.
    const foreignPiece = other.folder.pieces[0].id as string;
    expect((await req(t, "POST", `/folders/${folder.id}/pieces/${foreignPiece}/decision`, a.token, { decision: "ACCEPTER" })).statusCode).toBe(404);
    const second = (await req(t, "POST", "/folders", a.token, { clientId: (await newClient(t, a.token)), listIds: [] })).json();
    expect((await req(t, "POST", `/folders/${second.id}/pieces/${folder.pieces[0].id}/decision`, a.token, { decision: "ACCEPTER" })).statusCode).toBe(404);
  });

  it("ajout et retrait de pièce : une pièce avec fichiers est gardée, retirée ; recontrôle une seule fois", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { a, folder } = await setup(t);
    const added = await req(t, "POST", `/folders/${folder.id}/pieces`, a.token, item("Attestation"));
    expect(added.statusCode).toBe(201);
    const piece = folder.pieces[1].id as string;
    await req(t, "POST", `/folders/${folder.id}/link`, a.token);
    const fileId = await depositAs(a.orgId, folder.id, piece);
    expect((await req(t, "POST", `/folders/${folder.id}/pieces/${piece}/remove`, a.token)).statusCode).toBe(200);
    const f = (await req(t, "GET", `/folders/${folder.id}`, a.token)).json();
    expect(f.pieces.find((p: { id: string }) => p.id === piece)).toMatchObject({ status: "RETIREE", files: [expect.objectContaining({ id: fileId })] });
    expect(f.pieces.map((p: { label: string }) => p.label)).toContain("Attestation");
    // Avis en attente : pas de recontrôle ; avis fait : une fois.
    expect((await req(t, "POST", `/folders/${folder.id}/files/${fileId}/recheck`, a.token)).statusCode).toBe(409);
    await owner.db.execute(sql`update folder_files set ai_status = 'FAITE', ai_verdict = 'A_VERIFIER' where id = ${fileId}`);
    expect((await req(t, "POST", `/folders/${folder.id}/files/${fileId}/recheck`, a.token)).statusCode).toBe(200);
    await owner.db.execute(sql`update folder_files set ai_status = 'FAITE' where id = ${fileId}`);
    expect((await req(t, "POST", `/folders/${folder.id}/files/${fileId}/recheck`, a.token)).json()).toEqual({ error: "DEJA_RECONTROLE" });
  });

  it("export ZIP (tâche 11) : récapitulatif + fichiers aux octets identiques ; salarié 403 ; autre entreprise 404", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { a, folder } = await setup(t);
    expect((await req(t, "POST", `/folders/${folder.id}/link`, a.token)).statusCode).toBe(201);
    const f1 = await depositAs(a.orgId, folder.id, folder.pieces[0].id);
    const res = await req(t, "GET", `/folders/${folder.id}/zip`, a.token);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/zip");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="Dossier - Aide renovation\.zip"; filename\*=UTF-8''Dossier%20-%20Aide%20r%C3%A9novation\.zip$/);
    const z = res.rawPayload;
    const names = [...z.toString("latin1").matchAll(/PK\x01\x02[\s\S]{42}([\s\S]*?)(?=PK\x01\x02|PK\x05\x06)/g)].map((m) => Buffer.from(m[1]!, "latin1").toString("utf8"));
    expect(names).toEqual(["Récapitulatif.pdf", "01 - Facture.jpg"]);
    const [orig] = await owner.db.execute<{ content: Buffer }>(sql`select content from folder_file_contents where file_id = ${f1}`);
    expect(z.includes(orig!.content)).toBe(true);
    const field = await newField(t, a.token);
    expect((await req(t, "GET", `/folders/${folder.id}/zip`, field)).statusCode).toBe(403);
    const b = await newAdmin(t);
    expect((await req(t, "GET", `/folders/${folder.id}/zip`, b.token)).statusCode).toBe(404);
  });
});
