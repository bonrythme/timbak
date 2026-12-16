import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "./client.js";
import type { SeededOrg } from "./test-helpers.js";

/* Amorces des tests de conservation (T4.3 1b) : écrites en propriétaire, dates dans le passé. */
const ts = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export async function seedClient(owner: DbHandle, o: SeededOrg, name = "Mme Payet"): Promise<string> {
  const [c] = await owner.db.execute<{ id: string }>(sql`insert into clients (organization_id, name, created_by, email, phone, address_line1, postal_code, city, kind)
    values (${o.orgId}, ${name}, ${o.adminId}, 'payet@example.test', '0692000000', '3 rue des Lilas', '97410', 'Saint-Pierre', 'PARTICULIER') returning id`);
  return c!.id;
}

/** Mission avec photos et vocaux (octets compris), puis close à `closedAt` (ou laissée ouverte si null). */
export async function seedMission(owner: DbHandle, o: SeededOrg, opts: { photos?: number; vocals?: number; closedAt: Date | null; clientId?: string | null; title?: string }): Promise<{ id: string; reports: string[] }> {
  const [m] = await owner.db.execute<{ id: string }>(sql`insert into missions (organization_id, title, created_by, client_id, place, contact_name, contact_phone, instructions, steps)
    values (${o.orgId}, ${opts.title ?? "Payet"}, ${o.adminId}, ${opts.clientId ?? null}, '3 rue des Lilas', 'Mme Payet', '0692000000', 'Code portail 1234', '["Appeler Mme Payet"]'::jsonb) returning id`);
  const id = m!.id;
  const reports: string[] = [];
  const add = async (kind: "PHOTO" | "VOCAL") => {
    const r = randomUUID();
    const bytes = Buffer.from(`${kind}-${r}`);
    await owner.db.execute(sql`insert into field_reports (id, organization_id, mission_id, author_id, kind, mime, byte_size, duration_ms, sha256, captured_at)
      values (${r}, ${o.orgId}, ${id}, ${o.adminId}, ${kind}, ${kind === "PHOTO" ? "image/jpeg" : "audio/webm"}, ${bytes.length}, ${kind === "VOCAL" ? 3000 : null}, ${createHash("sha256").update(bytes).digest()}, now())`);
    await owner.db.execute(sql`insert into field_report_contents (report_id, organization_id, content) values (${r}, ${o.orgId}, ${bytes})`);
    reports.push(r);
  };
  for (let i = 0; i < (opts.photos ?? 0); i++) await add("PHOTO");
  for (let i = 0; i < (opts.vocals ?? 0); i++) await add("VOCAL");
  if (opts.closedAt) await owner.db.execute(sql`update missions set status = 'TERMINEE', started_at = ${ts(opts.closedAt)}::timestamptz, closed_at = ${ts(opts.closedAt)}::timestamptz where id = ${id}`);
  return { id, reports };
}

/** Dossier avec un fichier reçu à `receivedAt`. */
export async function seedFolder(owner: DbHandle, o: SeededOrg, opts: { clientId: string; missionId?: string | null; archivedAt?: Date | null; receivedAt: Date; title?: string }): Promise<{ id: string; fileId: string }> {
  const [f] = await owner.db.execute<{ id: string }>(sql`insert into folders (organization_id, client_id, mission_id, title, opened_by, archived_at)
    values (${o.orgId}, ${opts.clientId}, ${opts.missionId ?? null}, ${opts.title ?? "Aide rénovation"}, ${o.adminId}, ${ts(opts.archivedAt)}::timestamptz) returning id`);
  const [p] = await owner.db.execute<{ id: string }>(sql`insert into folder_pieces (organization_id, folder_id, position, label, accept) values (${o.orgId}, ${f!.id}, 1, 'Avis d''imposition', 'LES_DEUX') returning id`);
  const bytes = Buffer.from(`%PDF-piece-${randomUUID()}`);
  const [ff] = await owner.db.execute<{ id: string }>(sql`insert into folder_files (organization_id, piece_id, seq, source, mime, byte_size, sha256, received_at)
    values (${o.orgId}, ${p!.id}, 1, 'CLIENT', 'application/pdf', ${bytes.length}, ${sha(bytes)}, ${ts(opts.receivedAt)}::timestamptz) returning id`);
  await owner.db.execute(sql`insert into folder_file_contents (file_id, organization_id, content) values (${ff!.id}, ${o.orgId}, ${bytes})`);
  return { id: f!.id, fileId: ff!.id };
}

/** Document importé à `importedAt`, signé à `signedAt` (version 1) si donné ; rangé dans un dossier si `folderFileId`. */
export async function seedDocument(owner: DbHandle, o: SeededOrg, opts: { importedAt: Date; signedAt?: Date | null; folderFileId?: string | null; clientId?: string | null; title?: string }): Promise<{ id: string; versions: string[] }> {
  const [d] = await owner.db.execute<{ id: string }>(sql`insert into external_documents (organization_id, title, page_count, created_by, created_at, folder_file_id, client_id, state)
    values (${o.orgId}, ${opts.title ?? "Contrat Payet"}, 1, ${o.adminId}, ${ts(opts.importedAt)}::timestamptz, ${opts.folderFileId ?? null}, ${opts.clientId ?? null}, ${opts.signedAt ? "SIGNE" : "IMPORTE"}) returning id`);
  const versions: string[] = [];
  const add = async (seq: number, at: Date) => {
    const bytes = Buffer.from(`%PDF-doc-${randomUUID()}`);
    const signed = seq > 0;
    const [v] = await owner.db.execute<{ id: string }>(sql`insert into external_document_versions (organization_id, document_id, seq, base_seq, sha256, byte_size, placements, signature_sha256, signed_by, signed_at, created_at)
      values (${o.orgId}, ${d!.id}, ${seq}, ${signed ? 0 : null}, ${sha(bytes)}, ${bytes.length}, ${signed ? sql`'[{"page":1,"x":0.1,"y":0.1,"size":"NORMAL","kind":"COMPLET"}]'::jsonb` : sql`'[]'::jsonb`}, ${signed ? sha(bytes) : null}, ${signed ? o.adminId : null}, ${signed ? ts(at) : null}::timestamptz, ${ts(at)}::timestamptz) returning id`);
    await owner.db.execute(sql`insert into external_document_files (version_id, organization_id, content) values (${v!.id}, ${o.orgId}, ${bytes})`);
    versions.push(v!.id);
  };
  await add(0, opts.importedAt);
  if (opts.signedAt) await add(1, opts.signedAt);
  return { id: d!.id, versions };
}

/** Empreinte, par table publique, des lignes d'une entreprise (tables sans entreprise : en entier). */
export async function tableFingerprints(owner: DbHandle, orgId: string): Promise<Map<string, string>> {
  const tables = await owner.db.execute<{ t: string; has_org: boolean }>(sql`
    select c.relname as t, exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped) as has_org
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`);
  const out = new Map<string, string>();
  for (const { t, has_org } of tables) {
    const where = t === "organizations" ? sql`where x.id = ${orgId}` : has_org ? sql`where x.organization_id = ${orgId}` : sql``;
    const [r] = await owner.db.execute<{ h: string | null }>(sql`select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h from ${sql.identifier(t)} x ${where}`);
    out.set(t, r?.h ?? "");
  }
  return out;
}

export function changedTables(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...after.keys()].filter((t) => before.get(t) !== after.get(t)).sort();
}
