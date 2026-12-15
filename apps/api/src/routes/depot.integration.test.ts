import { readFileSync } from "node:fs";
import { organizations } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { testServer } from "../test-support.js";

/* T3.3 étape 2 (ADR-042) — page publique de dépôt : sans compte, jeton en en-tête, rien d'autre que les pièces. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const DEPOT = { publicUrl: "https://depot.exemple.fr", secret: Buffer.alloc(32, 7), keyVersion: 1 };
type T = ReturnType<typeof testServer>;
const fx = (name: string) => readFileSync(new URL(`../depot/fixtures/${name}`, import.meta.url));
const ip = () => `10.6.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, remoteAddress: ip(), ...(payload ? { payload } : {}) });

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";

async function setup(t: T, o: { title?: string; label?: string; accept?: string } = {}) {
  const email = `depot-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  const remoteAddress = ip();
  await t.server.inject({ method: "POST", url: "/auth/signup", remoteAddress, payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", remoteAddress, payload: { email, code } })).json().token as string;
  const orgId = (await req(t, "GET", "/me", token)).json().organization.id as string;
  await owner.db.update(organizations).set({ name: "PLOMBERIE DU LAGON", legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", siret: "99900000100019" }).where(eq(organizations.id, orgId));
  const clientId = (await req(t, "POST", "/clients", token, { name: "Mme Payet", email: "payet@exemple.fr", phone: "0692123456", addressLine1: "1 chemin des Goyaviers", addressLine2: null, postalCode: "97410", city: "Saint-Pierre" })).json().id as string;
  const item = (label: string) => ({ label, instructions: "Lisible, de moins de 3 mois", accept: o.accept ?? "LES_DEUX", checks: ["LISIBLE"] });
  const list = (await req(t, "POST", "/piece-lists", token, { name: "Aide rénovation", items: [item(o.label ?? "Facture"), item("Photo avant")], catalogItemIds: [] })).json();
  const folder = (await req(t, "POST", "/folders", token, { clientId, listIds: [list.id], ...(o.title ? { title: o.title } : {}) })).json();
  expect((await req(t, "POST", `/folders/${folder.id}/link`, token)).statusCode).toBe(201);
  const url = (await req(t, "GET", `/folders/${folder.id}/link`, token)).json().url as string;
  return { token, orgId, folder, link: url.split("#")[1]! };
}

const etat = (t: T, link: string | null, remoteAddress = ip()) => t.server.inject({ method: "GET", url: "/depot/etat", remoteAddress, headers: link === null ? {} : { "x-depot-token": link } });
const deposit = (t: T, link: string, pieceId: string, body: Buffer, type = "image/jpeg", remoteAddress = ip()) =>
  t.server.inject({ method: "POST", url: `/depot/pieces/${pieceId}`, remoteAddress, headers: { "x-depot-token": link, "content-type": type }, payload: body });

function expectPublicHeaders(r: { headers: Record<string, unknown> }) {
  expect(r.headers["x-robots-tag"]).toBe("noindex, nofollow");
  expect(r.headers["referrer-policy"]).toBe("no-referrer");
  expect(r.headers["cache-control"]).toBe("no-store");
  expect(r.headers["x-content-type-options"]).toBe("nosniff");
  expect(r.headers["content-security-policy"]).toBe(CSP);
  expect(String(r.headers["content-security-policy"])).not.toContain("unsafe");
}

describe("page de dépôt (sans compte)", () => {
  it("page, fichiers de la page et état : en-têtes stricts ; rien du client ni montant ; parcours de dépôt", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { token, folder, link } = await setup(t);
    const page = await t.server.inject({ method: "GET", url: "/depot" });
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expectPublicHeaders(page);
    for (const asset of ["depot.js", "depot.css"]) {
      const a = await t.server.inject({ method: "GET", url: `/depot/assets/${asset}` });
      expect(a.statusCode).toBe(200);
      expectPublicHeaders(a);
    }
    expect((await t.server.inject({ method: "GET", url: "/depot/assets/autre.js" })).statusCode).toBe(404);
    expect((await t.server.inject({ method: "GET", url: "/depot/assets/..%2Fpage.ts" })).statusCode).toBe(404);

    const s = await etat(t, link);
    expect(s.statusCode).toBe(200);
    expectPublicHeaders(s);
    expect(Object.keys(s.json()).sort()).toEqual(["companyName", "folderTitle", "pieces"]);
    expect(s.json()).toMatchObject({ companyName: "PLOMBERIE DU LAGON", folderTitle: "Aide rénovation" });
    for (const p of s.json().pieces) expect(Object.keys(p).sort()).toEqual(["accept", "files", "id", "instructions", "label", "reason", "state"]);
    for (const text of [page.body, s.body]) for (const secret of ["Payet", "payet@", "Goyaviers", "0692", "97410"]) expect(text).not.toContain(secret);

    const piece = folder.pieces[0].id as string;
    const r = await deposit(t, link, piece, fx("photo-exif.jpg"));
    expect([r.statusCode, r.json()]).toEqual([201, { state: "RECUE" }]);
    expectPublicHeaders(r);
    const after = (await etat(t, link)).json().pieces[0];
    expect(after).toMatchObject({ state: "RECUE", files: 1 });
    // Le serveur a retiré les métadonnées (position GPS, appareil) avant d'enregistrer.
    const f = (await req(t, "GET", `/folders/${folder.id}`, token)).json().pieces[0].files[0];
    const stored = await t.server.inject({ method: "GET", url: `/folders/${folder.id}/files/${f.id}`, headers: { authorization: `Bearer ${token}` } });
    expect(stored.rawPayload.equals(fx("photo-plain.jpg"))).toBe(true);
    // PNG : nettoyé aussi ; PDF accepté tel quel.
    expect((await deposit(t, link, piece, fx("image-text.png"), "image/png")).statusCode).toBe(201);
    expect((await deposit(t, link, piece, Buffer.from("%PDF-1.7\n%%EOF\n"), "application/pdf")).statusCode).toBe(201);
    const files = (await req(t, "GET", `/folders/${folder.id}`, token)).json().pieces[0].files;
    const png = await t.server.inject({ method: "GET", url: `/folders/${folder.id}/files/${files[1].id}`, headers: { authorization: `Bearer ${token}` } });
    expect(png.rawPayload.includes(Buffer.from("Mme Payet"))).toBe(false);
  });

  it("titre ou libellé avec du HTML : rendu en texte (JSON), jamais dans la page", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const evil = "<script>alert(1)</script>";
    const { link } = await setup(t, { title: `Dossier ${evil}`, label: `<img src=x onerror=alert(1)>` });
    const s = await etat(t, link);
    expect(s.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(s.json().folderTitle).toBe(`Dossier ${evil}`);
    expect(s.json().pieces[0].label).toBe("<img src=x onerror=alert(1)>");
    const page = await t.server.inject({ method: "GET", url: "/depot" });
    expect(page.body).not.toContain("alert(1)");
  });

  it("jeton absent ou mal formé, inconnu, expiré, révoqué, dossier rangé : la même 404", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const a = await setup(t);
    const ref = await etat(t, "A".repeat(43));
    expect(ref.statusCode).toBe(404);
    expectPublicHeaders(ref);
    for (const bad of [null, "", "court", "A".repeat(44), "A".repeat(42) + "!", a.link + "x"]) {
      const r = await etat(t, bad);
      expect([r.statusCode, r.body]).toEqual([404, ref.body]);
    }
    const b = await setup(t);
    await owner.db.execute(sql`update folder_links set expires_at = now() - interval '1 minute' where folder_id = ${b.folder.id}`);
    expect([(await etat(t, b.link)).statusCode, (await etat(t, b.link)).body]).toEqual([404, ref.body]);
    expect((await deposit(t, b.link, b.folder.pieces[0].id, fx("photo-plain.jpg"))).statusCode).toBe(404);
    const c = await setup(t);
    await req(t, "POST", `/folders/${c.folder.id}/link/revoke`, c.token);
    expect([(await etat(t, c.link)).statusCode, (await etat(t, c.link)).body]).toEqual([404, ref.body]);
    const d = await setup(t);
    await req(t, "POST", `/folders/${d.folder.id}/archive`, d.token);
    expect([(await etat(t, d.link)).statusCode, (await etat(t, d.link)).body]).toEqual([404, ref.body]);
    expect((await deposit(t, d.link, d.folder.pieces[0].id, fx("photo-plain.jpg"))).statusCode).toBe(404);
  });

  it("lien d'un dossier + pièce d'un autre dossier ou d'une autre entreprise → 404, rien écrit", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const a = await setup(t);
    const b = await setup(t);
    const other = (await req(t, "POST", "/folders", a.token, { clientId: a.folder.clientId, listIds: [], title: "Autre" })).json();
    const otherPiece = (await req(t, "POST", `/folders/${other.id}/pieces`, a.token, { label: "Pièce", instructions: "Lisible", accept: "LES_DEUX", checks: [] })).json().id as string;
    expect((await deposit(t, a.link, otherPiece, fx("photo-plain.jpg"))).statusCode).toBe(404);
    expect((await deposit(t, a.link, b.folder.pieces[0].id, fx("photo-plain.jpg"))).statusCode).toBe(404);
    expect((await deposit(t, a.link, "pas-un-id", fx("photo-plain.jpg"))).statusCode).toBe(404);
    const n = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from folder_files where organization_id in (${a.orgId}, ${b.orgId})`);
    expect(n[0]!.n).toBe(0);
  });

  it("fichier déguisé (HTML renommé .jpg, SVG) → 415 ; type non demandé → 415 ; trop lourd → 413 ; pièce acceptée → 409", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { token, folder, link } = await setup(t, { accept: "PHOTO" });
    const piece = folder.pieces[0].id as string;
    expect((await deposit(t, link, piece, Buffer.from("<html><script>alert(1)</script></html>"))).statusCode).toBe(415);
    expect((await deposit(t, link, piece, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), "image/svg+xml")).statusCode).toBe(415);
    expect((await deposit(t, link, piece, fx("photo-plain.jpg"), "image/png")).statusCode).toBe(415);
    const pdf = await deposit(t, link, piece, Buffer.from("%PDF-1.7\n%%EOF\n"), "application/pdf");
    expect([pdf.statusCode, pdf.json()]).toEqual([415, { error: "FORMAT_REFUSE" }]);
    const big = Buffer.concat([fx("photo-plain.jpg").subarray(0, -2), Buffer.alloc(3 * 1024 * 1024), Buffer.from([0xff, 0xd9])]);
    expect((await deposit(t, link, piece, big)).statusCode).toBe(413);
    expect((await deposit(t, link, piece, fx("photo-plain.jpg"))).statusCode).toBe(201);
    await req(t, "POST", `/folders/${folder.id}/pieces/${piece}/decision`, token, { decision: "ACCEPTER" });
    const closed = await deposit(t, link, piece, fx("photo-exif.jpg"));
    expect([closed.statusCode, closed.json()]).toEqual([409, { error: "PIECE_FERMEE" }]);
  });

  it("61e dépôt par adresse dans l'heure → 429 ; 121e lecture de l'état dans la minute → 429", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { link, folder } = await setup(t);
    const from = "10.99.1.1";
    // Lien inconnu : la limite par adresse compte quand même (rien n'est écrit).
    const codes: number[] = [];
    for (let i = 0; i < 61; i++) codes.push((await deposit(t, "B".repeat(43), folder.pieces[0].id, fx("photo-plain.jpg"), "image/jpeg", from)).statusCode);
    expect(codes.slice(0, 60).every((c) => c === 404)).toBe(true);
    expect(codes[60]).toBe(429);
    expect((await deposit(t, link, folder.pieces[0].id, fx("photo-plain.jpg"), "image/jpeg", from)).statusCode).toBe(429);
    const reads: number[] = [];
    for (let i = 0; i < 121; i++) reads.push((await etat(t, link, "10.99.2.2")).statusCode);
    expect(reads.slice(0, 120).every((c) => c === 200)).toBe(true);
    expect(reads[120]).toBe(429);
  });

  it("jeton jamais dans les journaux : en-tête masqué, adresses piégées non journalisées", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { link, folder } = await setup(t);
    await etat(t, link);
    await deposit(t, link, folder.pieces[0].id, fx("photo-plain.jpg"));
    await deposit(t, link, folder.pieces[0].id, Buffer.from("pas une photo"));
    await t.server.inject({ method: "GET", url: `/depot?t=${link}` });
    await t.server.inject({ method: "GET", url: `/depot/${link}` });
    await t.server.inject({ method: "GET", url: `/autre/${link}?x=${link}` });
    await t.server.inject({ method: "POST", url: `/depot/pieces/${link}`, headers: { "x-depot-token": link, "content-type": "image/jpeg" }, payload: fx("photo-plain.jpg") });
    const logs = t.logs.join("");
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain(link);
    expect(logs).not.toContain("x-depot-token\":\"");
  });

  it("aucun téléchargement public : toute autre adresse sous /depot → 404", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { link, folder } = await setup(t);
    await deposit(t, link, folder.pieces[0].id, fx("photo-plain.jpg"));
    for (const url of [`/depot/pieces/${folder.pieces[0].id}`, `/depot/fichiers`, `/depot/pieces/${folder.pieces[0].id}/files`, "/depot/etat/1"]) {
      const r = await t.server.inject({ method: "GET", url, headers: { "x-depot-token": link } });
      expect(r.statusCode).toBe(404);
    }
  });

  it("icône demandée par le navigateur : 204 vide, sans erreur dans la console du client", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const r = await t.server.inject({ method: "GET", url: "/favicon.ico" });
    expect(r.statusCode).toBe(204);
    expect(r.body).toBe("");
    expect(r.headers["x-robots-tag"]).toMatch(/noindex/);
  });

  it("la page montre la raison sociale, jamais le nom libre choisi à l'inscription (revue Fable)", async () => {
    const t = testServer(app.db, new Date(), { depot: DEPOT });
    const { orgId, link } = await setup(t);
    await owner.db.update(organizations).set({ name: "Banque de France", legalName: "SARL PLOMBERIE DU LAGON" }).where(eq(organizations.id, orgId));
    expect((await etat(t, link)).json().companyName).toBe("SARL PLOMBERIE DU LAGON");
  });

  it("sans réglage du lien : la page et l'état répondent 404", async () => {
    const t = testServer(app.db, new Date());
    expect((await t.server.inject({ method: "GET", url: "/depot" })).statusCode).toBe(404);
    expect((await etat(t, "A".repeat(43))).statusCode).toBe(404);
  });
});
