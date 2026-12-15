import { sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";

/*
 * « Pour mon comptable » (Classeur, ADR-043) : ce qui part dans le ZIP, sans les octets (tailles et empreintes seulement).
 * Lecture seule ; filtre explicite sur l'entreprise déclarée en plus de la RLS (un script superutilisateur ne déborde pas).
 * Brouillons, devis et documents signés jamais inclus ; factures reçues refusées exclues.
 */
const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

export interface ExportFileRef {
  id: string;
  size: number;
  sha256: string;
}
export interface ExportSale {
  id: string;
  number: string;
  kind: "FACTURE" | "ACOMPTE" | "AVOIR";
  issuedOn: string;
  clientName: string;
  htCents: number;
  vatCents: number;
  ttcCents: number;
  /** PDF figé de la facture ; `null` s'il manque (signalé dans le lisez-moi). */
  pdf: ExportFileRef | null;
  /** Fichier gardé de l'envoi déposé sur la plateforme, s'il y en a un. */
  einvoice: (ExportFileRef & { ext: "pdf" | "xml" }) | null;
}
export interface ExportPurchase {
  id: string;
  /** Date de la facture, sinon date de réception (date locale du territoire). */
  date: string;
  dateIsReception: boolean;
  supplier: string;
  number: string | null;
  isCreditNote: boolean;
  /** `null` : monnaie inconnue ; autre que EUR : montants dans cette monnaie, jamais présentés en euros (ADR-032). */
  currency: string | null;
  htCents: number | null;
  vatCents: number | null;
  ttcCents: number | null;
  original: (ExportFileRef & { mediaType: string }) | null;
  readable: ExportFileRef | null;
}

export async function exportSales(tx: Tx, range: { start: string; end: string }): Promise<ExportSale[]> {
  const rows = await tx.execute<{
    id: string;
    number: string;
    kind: ExportSale["kind"];
    issued_on: string;
    client_name: string | null;
    ht: string;
    vat: string;
    ttc: string;
    pdf_size: number | null;
    pdf_sha: string | null;
    e_id: string | null;
    e_size: number | null;
    e_sha: string | null;
    e_pdf: boolean | null;
  }>(sql`
    select i.id, i.number, i.kind::text as kind, i.issued_on::text as issued_on, i.client_snapshot->>'name' as client_name,
      coalesce(i.total_ht_cents, 0)::text as ht, coalesce(i.total_vat_cents, 0)::text as vat, coalesce(i.total_ttc_cents, 0)::text as ttc,
      octet_length(d.pdf) as pdf_size, d.sha256 as pdf_sha,
      e.id as e_id, octet_length(e.content) as e_size, e.sha256 as e_sha, substring(e.content from 1 for 5) = '%PDF-'::bytea as e_pdf
    from invoices i
    left join invoice_documents d on d.invoice_id = i.id and d.organization_id = ${ORG}
    left join lateral (
      select f.id, f.content, f.sha256 from einvoice_outgoing o join einvoice_outgoing_files f on f.outgoing_id = o.id
      where o.invoice_id = i.id and o.state = 'DEPOSEE' and o.organization_id = ${ORG} order by o.settled_at desc nulls last limit 1
    ) e on true
    where i.organization_id = ${ORG} and i.status = 'EMISE' and i.issued_on between ${range.start} and ${range.end}
    order by i.issued_on, i.number`);
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    kind: r.kind,
    issuedOn: r.issued_on,
    clientName: r.client_name ?? "",
    htCents: Number(r.ht),
    vatCents: Number(r.vat),
    ttcCents: Number(r.ttc),
    pdf: r.pdf_size !== null && r.pdf_sha ? { id: r.id, size: r.pdf_size, sha256: r.pdf_sha } : null,
    einvoice: r.e_id && r.e_size !== null && r.e_sha ? { id: r.e_id, size: r.e_size, sha256: r.e_sha, ext: r.e_pdf ? "pdf" : "xml" } : null,
  }));
}

export async function exportPurchases(tx: Tx, range: { start: string; end: string }, timeZone: string): Promise<ExportPurchase[]> {
  const rows = await tx.execute<{
    id: string;
    doc_on: string;
    by_reception: boolean;
    supplier: string | null;
    number: string | null;
    credit: boolean;
    currency: string | null;
    ht: string | null;
    vat: string | null;
    ttc: string | null;
    o_id: string | null;
    o_size: number | null;
    o_sha: string | null;
    o_type: string | null;
    l_id: string | null;
    l_size: number | null;
    l_sha: string | null;
  }>(sql`
    select * from (
      select r.id, coalesce(r.issue_date, (r.received_at at time zone ${timeZone})::date)::text as doc_on, r.issue_date is null as by_reception,
        r.seller_name as supplier, r.number, r.is_credit_note as credit, r.currency,
        r.total_ht_cents::text as ht, r.total_vat_cents::text as vat, r.total_ttc_cents::text as ttc,
        o.id as o_id, octet_length(o.content) as o_size, o.sha256 as o_sha, o.media_type as o_type,
        l.id as l_id, octet_length(l.content) as l_size, l.sha256 as l_sha
      from received_invoices r
      left join received_invoice_files o on o.invoice_id = r.id and o.kind = 'ORIGINAL' and o.content is not null and o.organization_id = ${ORG}
      left join received_invoice_files l on l.invoice_id = r.id and l.kind = 'LISIBLE' and l.content is not null and l.organization_id = ${ORG}
      where r.organization_id = ${ORG} and r.state <> 'REFUSEE'
    ) x where x.doc_on between ${range.start} and ${range.end}
    order by x.doc_on, x.supplier, x.number`);
  const n = (v: string | null) => (v === null ? null : Number(v));
  return rows.map((r) => ({
    id: r.id,
    date: r.doc_on,
    dateIsReception: r.by_reception,
    supplier: r.supplier ?? "",
    number: r.number,
    isCreditNote: r.credit,
    currency: r.currency,
    htCents: n(r.ht),
    vatCents: n(r.vat),
    ttcCents: n(r.ttc),
    original: r.o_id && r.o_size !== null && r.o_sha ? { id: r.o_id, size: r.o_size, sha256: r.o_sha, mediaType: r.o_type ?? "" } : null,
    readable: r.l_id && r.l_size !== null && r.l_sha ? { id: r.l_id, size: r.l_size, sha256: r.l_sha } : null,
  }));
}

/** Dossiers ouverts pendant la période, ou ayant reçu un fichier pendant la période (rangés compris). */
export async function exportFolderIds(tx: Tx, range: { start: string; end: string }, timeZone: string): Promise<string[]> {
  const rows = await tx.execute<{ id: string }>(sql`
    select f.id from folders f
    where f.organization_id = ${ORG} and (
      (f.opened_at at time zone ${timeZone})::date between ${range.start} and ${range.end}
      or exists (
        select 1 from folder_pieces p join folder_files x on x.piece_id = p.id
        where p.folder_id = f.id and x.purged_at is null and (x.received_at at time zone ${timeZone})::date between ${range.start} and ${range.end}
      )
    )
    order by f.opened_at, f.id`);
  return rows.map((r) => r.id);
}

export type ExportFileKind = "INVOICE_PDF" | "EINVOICE_FILE" | "RECEIVED_FILE" | "RECEIVED_READABLE";

/** Octets d'un fichier de l'export (un seul à la fois) ; `null` s'il n'existe plus. */
export async function readExportFile(tx: Tx, kind: ExportFileKind, id: string): Promise<Buffer | null> {
  const q =
    kind === "INVOICE_PDF"
      ? sql`select pdf as b from invoice_documents where invoice_id = ${id} and organization_id = ${ORG}`
      : kind === "EINVOICE_FILE"
        ? sql`select content as b from einvoice_outgoing_files where id = ${id} and organization_id = ${ORG}`
        : sql`select content as b from received_invoice_files where id = ${id} and organization_id = ${ORG}`;
  const [r] = await tx.execute<{ b: Buffer | Uint8Array | null }>(q);
  return r?.b ? Buffer.from(r.b) : null;
}
