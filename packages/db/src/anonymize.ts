import { anonymizedClientName, anonymizedDocumentTitle, anonymizedFolderTitle, anonymizedMissionTitle, type TradePack } from "@timbak/shared";
import { sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { eraseAndWithdrawPendingAction } from "./pending-actions.js";
import { auditLogs } from "./schema/index.js";

/*
 * Anonymiser un client (T4.3 1b, ADR-048) : geste du dirigeant, dans une transaction. Factures, avoirs, devis signés
 * et leurs copies figées restent tels quels (obligation légale) ; tout le reste qui nomme le client est vidé ou
 * renommé. Refus si une facture reste à payer, si une mission est ouverte ou si un envoi part dans les 5 secondes.
 */
/** Client anonymisé (ADR-048) : plus aucun envoi préparé pour lui, sa fiche reste figée. */
export async function isClientAnonymized(tx: Tx, clientId: string | null): Promise<boolean> {
  if (!clientId) return false;
  const [c] = await tx.execute<{ a: boolean }>(sql`select anonymized_at is not null as a from clients where id = ${clientId} and organization_id = ${ORG}`);
  return c?.a ?? false;
}

export type AnonymizeError = "INTROUVABLE" | "FACTURE_EN_COURS" | "MISSION_EN_COURS" | "ACTION_EN_COURS";
const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERASED_TRANSCRIPT = "Texte effacé (client anonymisé).";

/** Actions qui visent le client (par l'objet de leur contenu, ou la mission d'un email de report). */
function actionsOfClient(clientId: string, requestIds: string[], statuses: string[]) {
  const reqs = requestIds.length ? sql`(${sql.join(requestIds.map((r) => sql`${r}::uuid`), sql`, `)})` : sql`(null::uuid)`;
  return sql`
    select a.id, a.status::text as status from pending_actions a
    where a.organization_id = ${ORG} and a.status::text in (${sql.join(statuses.map((s) => sql`${s}`), sql`, `)}) and (
      (a.kind = 'QUOTE_EMAIL' and exists (select 1 from quotes q where q.id = (a.payload->>'quoteId')::uuid and q.client_id = ${clientId}))
      or (a.kind in ('INVOICE_EMAIL', 'INVOICE_REMINDER') and exists (select 1 from invoices i where i.id = (a.payload->>'invoiceId')::uuid and i.client_id = ${clientId}))
      or (a.kind = 'DOCUMENT_EMAIL' and exists (select 1 from external_documents d where d.id = (a.payload->>'documentId')::uuid and d.client_id = ${clientId}))
      or (a.kind = 'DEPOT_EMAIL' and exists (select 1 from folders f where f.id = (a.payload->>'folderId')::uuid and f.client_id = ${clientId}))
      or (a.kind = 'REQUEST_REPLY' and (a.payload->>'requestId')::uuid in ${reqs})
      or (a.kind = 'EMAIL' and a.source like 'r5:%' and exists (select 1 from missions m where m.id::text = substr(a.source, 4) and m.client_id = ${clientId}))
    )`;
}

export async function anonymizeClient(tx: Tx, clientId: string, ctx: { userId: string; now: Date; pack: TradePack | null }): Promise<{ ok: true } | { error: AnonymizeError }> {
  if (!UUID.test(clientId)) return { error: "INTROUVABLE" };
  const [c] = await tx.execute<{ id: string; email: string | null; anonymized: boolean }>(sql`
    select id, email, anonymized_at is not null as anonymized from clients where id = ${clientId} and organization_id = ${ORG} for update`);
  if (!c) return { error: "INTROUVABLE" };
  if (c.anonymized) return { ok: true };

  const [due] = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from invoices i
    where i.organization_id = ${ORG} and i.client_id = ${clientId} and i.status = 'EMISE' and i.kind <> 'AVOIR'
      and i.total_ttc_cents
        - coalesce((select sum(a.total_ttc_cents) from invoices a where a.credited_invoice_id = i.id and a.kind = 'AVOIR' and a.status = 'EMISE'), 0)
        - coalesce((select sum(case when p.cancels_payment_id is null then p.amount_cents else -p.amount_cents end) from invoice_payments p where p.invoice_id = i.id), 0) > 0`);
  if ((due?.n ?? 0) > 0) return { error: "FACTURE_EN_COURS" };
  const [openMissions] = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from missions where organization_id = ${ORG} and client_id = ${clientId} and status in ('A_FAIRE', 'COMMENCEE')`);
  if ((openMissions?.n ?? 0) > 0) return { error: "MISSION_EN_COURS" };

  // Demandes du client : rattachées, ou non rattachées venues de la même adresse.
  const requests = await tx.execute<{ id: string }>(sql`
    select id from client_requests where organization_id = ${ORG}
      and (client_id = ${clientId} or (client_id is null and ${c.email}::text is not null and lower(contact_email) = lower(${c.email}::text)))
    for update`);
  const requestIds = requests.map((r) => r.id);
  // Verrou sur toutes les actions du client pas encore terminées (revue Fable I1) : une validation sur un autre
  // appareil attend la fin de l'anonymisation, ou l'anonymisation la voit et refuse.
  const open = await tx.execute<{ id: string; status: string }>(sql`${actionsOfClient(clientId, requestIds, ["PENDING_APPROVAL", "APPROVED", "EXECUTING"])} for update of a`);
  if (open.some((a) => a.status !== "PENDING_APPROVAL")) return { error: "ACTION_EN_COURS" };

  // 1) Fiche client (d'abord : les déclencheurs suivants vérifient l'anonymisation).
  await tx.execute(sql`
    update clients set name = ${anonymizedClientName(clientId)}, email = null, phone = null, address_line1 = null, address_line2 = null,
      postal_code = null, city = null, siren = case when kind = 'PROFESSIONNEL' then siren end,
      archived_at = coalesce(archived_at, ${ctx.now.toISOString()}::timestamptz), anonymized_at = ${ctx.now.toISOString()}::timestamptz, updated_at = now()
    where id = ${clientId}`);

  // 2) Missions (toutes closes ici), leurs vocaux mis par écrit et leurs propositions.
  const missions = await tx.execute<{ id: string }>(sql`select id from missions where organization_id = ${ORG} and client_id = ${clientId}`);
  for (const m of missions) {
    await tx.execute(sql`
      update missions set title = ${anonymizedMissionTitle(m.id, ctx.pack)}, place = null, contact_name = null, contact_phone = null,
        instructions = null, steps = '[]'::jsonb, updated_at = now() where id = ${m.id}`);
  }
  if (missions.length > 0) {
    const ids = sql`(${sql.join(missions.map((m) => sql`${m.id}::uuid`), sql`, `)})`;
    // Compté : une ligne non modifiée (droits) ferait mentir l'écran (revue Fable C1).
    const [want] = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from field_report_transcripts t join field_reports r on r.id = t.report_id and r.organization_id = t.organization_id
      where t.organization_id = ${ORG} and r.mission_id in ${ids} and t.text is not null and t.text <> ${ERASED_TRANSCRIPT}`);
    const done = await tx.execute(sql`
      update field_report_transcripts t set text = ${ERASED_TRANSCRIPT}
      from field_reports r where r.id = t.report_id and r.organization_id = ${ORG} and r.mission_id in ${ids} and t.text is not null and t.text <> ${ERASED_TRANSCRIPT}
      returning t.report_id`);
    if (done.length !== (want?.n ?? 0)) throw new Error("anonymizeClient : textes des vocaux non effacés");
    await tx.execute(sql`update mission_suggestions set summary = '—' where organization_id = ${ORG} and mission_id in ${ids} and summary <> '—'`);
  }

  // 3) Demandes : coordonnées, texte, formulaire, lecture de l'assistant ; emails reçus bruts.
  if (requestIds.length > 0) {
    const ids = sql`(${sql.join(requestIds.map((r) => sql`${r}::uuid`), sql`, `)})`;
    await tx.execute(sql`
      update client_requests set contact_name = null, contact_email = null, contact_phone = null, contact_address = null,
        wanted = '', form = null, reading = null, light_detail = null, updated_at = now() where id in ${ids}`);
    await tx.execute(sql`update inbound_emails set raw = null where organization_id = ${ORG} and request_id in ${ids} and raw is not null`);
  }

  // 4) Brouillons de devis et de factures : adresse du chantier et note (les pièces émises ne changent jamais).
  await tx.execute(sql`update quotes set site = null, note = null where organization_id = ${ORG} and client_id = ${clientId} and status = 'BROUILLON'`);
  await tx.execute(sql`update invoices set site = null, note = null, purchase_order = null where organization_id = ${ORG} and client_id = ${clientId} and status = 'BROUILLON'`);

  // 5) Dossiers : titre, liens coupés, motifs ; les pièces gardent leur durée normale.
  const folders = await tx.execute<{ id: string }>(sql`select id from folders where organization_id = ${ORG} and client_id = ${clientId}`);
  for (const f of folders) {
    await tx.execute(sql`update folders set title = ${anonymizedFolderTitle(f.id)} where id = ${f.id}`);
    await tx.execute(sql`update folder_links set revoked_at = ${ctx.now.toISOString()}::timestamptz where organization_id = ${ORG} and folder_id = ${f.id} and revoked_at is null`);
    await tx.execute(sql`update folder_pieces set redo_reason = null where organization_id = ${ORG} and folder_id = ${f.id} and redo_reason is not null`);
    await tx.execute(sql`
      update folder_files ff set ai_motif = null from folder_pieces p
      where p.id = ff.piece_id and p.organization_id = ${ORG} and p.folder_id = ${f.id} and ff.ai_motif is not null`);
  }

  // 6) Documents importés ou signés pour ce client : titre.
  const docs = await tx.execute<{ id: string }>(sql`select id from external_documents where organization_id = ${ORG} and client_id = ${clientId}`);
  for (const d of docs) await tx.execute(sql`update external_documents set title = ${anonymizedDocumentTitle(d.id)}, updated_at = now() where id = ${d.id}`);

  // 7) Envois encore à valider : vidés puis mis à l'écart.
  for (const a of open) if (!(await eraseAndWithdrawPendingAction(tx, a.id))) throw new Error("anonymizeClient : envoi non retiré");

  await tx.insert(auditLogs).values({ organizationId: ORG, userId: ctx.userId, action: "CLIENT_ANONYMIZED", entityType: "CLIENT", entityId: clientId, at: ctx.now });
  return { ok: true };
}
