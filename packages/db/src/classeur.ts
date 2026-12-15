import { and, eq, sql } from "drizzle-orm";
import {
  clientTotals,
  FOLD_FROM,
  FOLD_TO,
  likePattern,
  searchWords,
  OVERVIEW_PREVIEW,
  SEARCH_GROUPS,
  SEARCH_LIMIT,
  type ClientOverviewDto,
  type ClientSummary,
  type OverviewLine,
  type OverviewSection,
  type ParsedQuery,
  type SearchGroup,
  type SearchItem,
  type SearchResultDto,
} from "@timbak/shared";
import { listExternalDocuments } from "./external-documents.js";
import { listFolders } from "./folders.js";
import { clientInvoiceFacts, listInvoices } from "./invoices.js";
import { listMissionsForClient } from "./missions.js";
import type { Tx } from "./org-context.js";

/** Motif « finit par » (`%`, `_`, `\` pris comme du texte). */
const likeEnd = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}`;
import { listQuotes, toClientDto } from "./quotes.js";
import { clients } from "./schema/quotes.js";

/*
 * Classeur (ADR-043) : fiche client, résumé de « Mes clients », recherche globale. Lecture seule, à la volée (aucune
 * table d'index). Chaque requête filtre EN PLUS explicitement sur l'entreprise déclarée (leçon T3.3 : un script lancé en
 * superutilisateur, qui ignore la RLS, ne doit jamais déborder sur une autre entreprise).
 */
const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : null);

export async function clientOverview(tx: Tx, clientId: string, today: string, only?: OverviewSection): Promise<ClientOverviewDto | null> {
  if (!UUID.test(clientId)) return null;
  const [row] = await tx.select().from(clients).where(and(eq(clients.id, clientId), sql`${clients.organizationId} = ${ORG}`));
  if (!row) return null;
  const year = Number(today.slice(0, 4));
  const [quotes, invoices, openFolders, oldFolders, missions, docs, oldDocs, facts] = await Promise.all([
    listQuotes(tx, today, { clientId }),
    listInvoices(tx, today, { clientId }),
    listFolders(tx, { archived: false, clientId }),
    listFolders(tx, { archived: true, clientId }),
    listMissionsForClient(tx, clientId),
    listExternalDocuments(tx, { archived: false, q: null, clientId }),
    listExternalDocuments(tx, { archived: true, q: null, clientId }),
    clientInvoiceFacts(tx, clientId),
  ]);
  const all: Record<OverviewSection, OverviewLine[]> = {
    QUOTES: quotes.map((q) => ({ id: q.id, label: q.number, state: q.displayState, kind: null, amountCents: q.totalTtcCents, date: day(q.signedAt ?? q.updatedAt), archived: false })),
    INVOICES: invoices.map((i) => ({
      id: i.id,
      label: i.number,
      state: i.status === "BROUILLON" ? "BROUILLON" : (i.state ?? "BROUILLON"),
      kind: i.kind,
      amountCents: i.totalTtcCents,
      date: i.issuedOn ?? day(i.updatedAt),
      archived: false,
    })),
    FOLDERS: [...openFolders, ...oldFolders].map((f) => ({ id: f.id, label: f.title, state: f.state, kind: null, amountCents: null, date: day(f.openedAt.toISOString()), archived: f.archivedAt !== null })),
    MISSIONS: missions.map((m) => ({ id: m.id, label: m.title, state: m.status, kind: null, amountCents: null, date: m.scheduledOn ?? day(m.startedAt), archived: false })),
    DOCUMENTS: [...docs, ...oldDocs].map((d) => ({ id: d.id, label: d.title, state: d.state, kind: null, amountCents: null, date: day(d.updatedAt), archived: d.archived })),
  };
  const keys = (only ? [only] : (Object.keys(all) as OverviewSection[])).filter((k) => all[k].length > 0);
  return {
    client: toClientDto(row),
    totals: { year, ...clientTotals(facts, { year, today }) },
    sections: keys.map((key) => ({ key, count: all[key].length, lines: only ? all[key] : all[key].slice(0, OVERVIEW_PREVIEW) })),
  };
}

/**
 * Résumé de chaque client pour « Mes clients », en UNE requête agrégée (pas un appel par client) : factures émises
 * restant à payer (TTC − avoirs − paiements nets, comme `invoiceBalance`) et dernière activité.
 */
export async function clientSummaries(tx: Tx): Promise<ClientSummary[]> {
  const rows = await tx.execute<{ client_id: string; due_count: number; due_cents: string; last_at: string | null }>(sql`
    select c.id as client_id, coalesce(d.due_count, 0)::int as due_count, coalesce(d.due_cents, 0)::text as due_cents,
      to_char(greatest(c.updated_at, a.last_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as last_at
    from clients c
    left join lateral (
      select count(*) filter (where x.rest > 0) as due_count, sum(x.rest) filter (where x.rest > 0) as due_cents
      from (
        select i.total_ttc_cents
          - coalesce((select sum(a.total_ttc_cents) from invoices a where a.credited_invoice_id = i.id and a.kind = 'AVOIR' and a.status = 'EMISE'), 0)
          - coalesce((select sum(case when p.cancels_payment_id is null then p.amount_cents else -p.amount_cents end) from invoice_payments p where p.invoice_id = i.id), 0) as rest
        from invoices i
        where i.client_id = c.id and i.organization_id = ${ORG} and i.status = 'EMISE' and i.kind <> 'AVOIR'
      ) x
    ) d on true
    left join lateral (
      select max(t) as last_at from (
        select max(q.updated_at) as t from quotes q where q.client_id = c.id and q.organization_id = ${ORG}
        union all select max(i.updated_at) from invoices i where i.client_id = c.id and i.organization_id = ${ORG}
        union all select max(f.opened_at) from folders f where f.client_id = c.id and f.organization_id = ${ORG}
        union all select max(m.updated_at) from missions m where m.client_id = c.id and m.organization_id = ${ORG}
        union all select max(e.updated_at) from external_documents e where e.client_id = c.id and e.organization_id = ${ORG}
      ) u
    ) a on true
    where c.organization_id = ${ORG}`);
  return rows.map((r) => ({ clientId: r.client_id, dueCount: r.due_count, dueCents: Number(r.due_cents), lastActivityAt: r.last_at }));
}

const folded = (col: ReturnType<typeof sql>) => sql`lower(translate(${col}, ${FOLD_FROM}, ${FOLD_TO}))`;

/** Recherche globale : 20 résultats au plus, groupés dans l'ordre de `SEARCH_GROUPS`, groupes vides absents. */
export async function searchAll(tx: Tx, q: ParsedQuery): Promise<SearchResultDto> {
  // Mots dans le désordre (T4.1) : chaque mot doit se trouver dans le même champ, `AND` de `LIKE` échappés.
  const words = q.text.length >= 2 ? searchWords(q.text).map(likePattern) : [];
  const num = q.number ? likePattern(q.number) : null;
  const amount = q.amountCents;
  const textMatch = (col: ReturnType<typeof sql>) =>
    words.length > 0 ? sql`(${sql.join(words.map((w) => sql`${folded(col)} like ${w} escape '\\'`), sql` and `)})` : sql`false`;
  const numMatch = (col: ReturnType<typeof sql>) => (num ? sql`upper(${col}) like ${num} escape '\\'` : sql`false`);
  /** Numéro égal ou qui finit par la saisie : en tête de son groupe (« 12 » trouve F-2026-0012 avant F-2026-0120). */
  const numFirst = (col: ReturnType<typeof sql>) => (q.number ? sql`(upper(${col}) like ${likeEnd(q.number)} escape '\\') desc,` : sql``);
  const amountMatch = (ttc: ReturnType<typeof sql>, ht: ReturnType<typeof sql>) => (amount !== null ? sql`(${ttc} = ${amount} or ${ht} = ${amount})` : sql`false`);
  type Row = { id: string; label: string; detail: string | null; state: string | null; amount: string | null; currency: string | null; client_id: string | null; archived: boolean };
  const run = (query: ReturnType<typeof sql>) => tx.execute<Row>(sql`${query} limit ${SEARCH_LIMIT}`);

  const found: Record<SearchGroup, Row[]> = {
    CLIENTS: await run(sql`select c.id, c.name as label, c.city as detail, null as state, null as amount, null as currency, c.id as client_id, c.archived_at is not null as archived
      from clients c where c.organization_id = ${ORG} and ${textMatch(sql`c.name`)} order by c.archived_at is not null, lower(c.name)`),
    QUOTES: await run(sql`select q.id, q.number as label, c.name as detail, q.status::text as state, q.total_ttc_cents::text as amount, null as currency, q.client_id, false as archived
      from quotes q left join clients c on c.id = q.client_id
      where q.organization_id = ${ORG} and q.number is not null and (${numMatch(sql`q.number`)} or ${amountMatch(sql`q.total_ttc_cents`, sql`q.total_ht_cents`)}) order by ${numFirst(sql`q.number`)} q.updated_at desc`),
    INVOICES: await run(sql`select i.id, i.number as label, i.client_snapshot->>'name' as detail, i.kind::text as state, i.total_ttc_cents::text as amount, null as currency, i.client_id, false as archived
      from invoices i where i.organization_id = ${ORG} and i.status = 'EMISE' and (${numMatch(sql`i.number`)} or ${amountMatch(sql`i.total_ttc_cents`, sql`i.total_ht_cents`)}) order by ${numFirst(sql`i.number`)} i.issued_on desc, i.number desc`),
    RECEIVED: await run(sql`select r.id, r.seller_name as label, r.number as detail, r.state::text as state, r.total_ttc_cents::text as amount, r.currency, null as client_id, false as archived
      from received_invoices r where r.organization_id = ${ORG}
        and (${textMatch(sql`r.seller_name`)} or ${numMatch(sql`r.number`)} or (coalesce(r.currency, 'EUR') = 'EUR' and ${amountMatch(sql`r.total_ttc_cents`, sql`r.total_ht_cents`)}))
      order by ${numFirst(sql`r.number`)} r.received_at desc`),
    FOLDERS: await run(sql`select f.id, f.title as label, c.name as detail, null as state, null as amount, null as currency, f.client_id, f.archived_at is not null as archived
      from folders f left join clients c on c.id = f.client_id where f.organization_id = ${ORG} and ${textMatch(sql`f.title`)} order by f.opened_at desc`),
    MISSIONS: await run(sql`select m.id, m.title as label, c.name as detail, m.status::text as state, null as amount, null as currency, m.client_id, false as archived
      from missions m left join clients c on c.id = m.client_id where m.organization_id = ${ORG} and ${textMatch(sql`m.title`)} order by m.updated_at desc`),
    DOCUMENTS: await run(sql`select e.id, e.title as label, c.name as detail, e.state as state, null as amount, null as currency, e.client_id, e.archived_at is not null as archived
      from external_documents e left join clients c on c.id = e.client_id where e.organization_id = ${ORG} and ${textMatch(sql`e.title`)} order by e.updated_at desc`),
  };
  // Places réparties équitablement : chaque groupe non vide garde sa part, le reste revient aux groupes plus nombreux
  // (25 clients « Dupont » ne cachent pas le dossier « Dupont »).
  const take = Object.fromEntries(SEARCH_GROUPS.map((k) => [k, 0])) as Record<SearchGroup, number>;
  for (let left = SEARCH_LIMIT, moved = true; left > 0 && moved; ) {
    moved = false;
    for (const key of SEARCH_GROUPS)
      if (left > 0 && take[key] < found[key].length) {
        take[key]++;
        left--;
        moved = true;
      }
  }
  const groups: SearchResultDto["groups"] = [];
  for (const key of SEARCH_GROUPS) {
    const items: SearchItem[] = found[key].slice(0, take[key]).map((r) => ({
      id: r.id,
      label: r.label ?? "",
      detail: r.detail,
      state: r.state,
      amountCents: r.amount === null ? null : Number(r.amount),
      currency: r.currency,
      clientId: r.client_id,
      archived: r.archived,
    }));
    if (items.length > 0) groups.push({ key, items });
  }
  return { groups };
}

