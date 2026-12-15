import { localDate, reminderDue, type Territory } from "@timbak/shared";
import { and, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { getDepotEmailDraft, prepareDepotEmail, withdrawStaleRelances } from "./folder-email.js";
import type { Tx } from "./org-context.js";
import { clients } from "./schema/index.js";
import { folderLinks, folderPieces, folders } from "./schema/folders.js";

/*
 * Relances des dossiers incomplets (T3.3 PR 2b, tâche 10, ADR-042). Le passage horaire prépare seulement l'action
 * `DEPOT_EMAIL` variante `RELANCE` de l'étape due (J+3 puis J+7 après le premier partage du lien, en dates locales
 * du territoire) ; elle ne part qu'après validation du dirigeant et 5 s d'annulation. Transaction `SYSTEM` de
 * `withOrgContext` (RLS, doublée d'un filtre explicite sur l'entreprise : un script local en superutilisateur ne déborde pas). Comme ADR-035 : seule l'étape la plus haute atteinte est proposée, une étape faite ne revient pas.
 */
const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

/**
 * Plus haute étape consommée par dossier : relance à valider, validée, en cours, partie, non confirmée, ou ignorée par
 * le dirigeant. Une relance écartée par Timbak (remplacée) ou en erreur ne consomme rien.
 */
async function stepsDone(tx: Tx, folderIds: readonly string[]): Promise<Map<string, 0 | 1 | 2>> {
  const out = new Map<string, 0 | 1 | 2>(folderIds.map((id) => [id, 0]));
  if (folderIds.length === 0) return out;
  const rows = await tx.execute<{ folder_id: string; step: number }>(sql`
    select a.payload->>'folderId' as folder_id, max((a.payload->>'step')::int) as step
    from pending_actions a
    where a.organization_id = ${ORG} and a.kind = 'DEPOT_EMAIL' and a.payload->>'variant' = 'RELANCE' and a.payload ? 'step'
      and a.payload->>'folderId' in (${sql.join(folderIds.map((f) => sql`${f}`), sql`, `)})
      and (
        a.status in ('PENDING_APPROVAL', 'APPROVED', 'EXECUTING', 'DONE')
        or (a.status = 'FAILED' and a.outcome = 'INCERTAIN')
        or (a.status = 'REJECTED' and exists (
          select 1 from pending_action_events e where e.action_id = a.id and e.event = 'REJECTED' and e.user_id is not null))
      )
    group by 1`);
  for (const r of rows) out.set(r.folder_id, Math.min(2, Math.max(0, r.step)) as 0 | 1 | 2);
  return out;
}

/** Prépare les relances dues aujourd'hui (`today` = date locale du territoire). */
export async function prepareFolderReminders(tx: Tx, today: string, territory: Territory = "FR_METRO", now: Date = new Date()): Promise<{ prepared: number }> {
  // Relances en attente devenues fausses (pièces, lien, dossier) : retirées avant de calculer ce qui est dû.
  const waiting = await tx.execute<{ folder_id: string }>(sql`
    select distinct payload->>'folderId' as folder_id from pending_actions
    where organization_id = ${ORG} and kind = 'DEPOT_EMAIL' and status = 'PENDING_APPROVAL' and payload->>'variant' = 'RELANCE'`);
  for (const w of waiting) await withdrawStaleRelances(tx, w.folder_id, now);
  const rows = await tx
    .selectDistinct({ id: folders.id, firstShared: folders.firstLinkSharedAt, linkId: folderLinks.id, email: clients.email })
    .from(folders)
    .innerJoin(clients, eq(clients.id, folders.clientId))
    .innerJoin(folderLinks, and(eq(folderLinks.folderId, folders.id), isNull(folderLinks.revokedAt), gt(folderLinks.expiresAt, now)))
    .innerJoin(folderPieces, and(eq(folderPieces.folderId, folders.id), inArray(folderPieces.status, ["A_DEPOSER", "A_REFAIRE"])))
    .where(and(eq(folders.organizationId, ORG), isNull(folders.archivedAt), isNotNull(folders.firstLinkSharedAt), isNotNull(clients.email)));
  if (rows.length === 0) return { prepared: 0 };
  const [ctx] = await tx.execute<{ org: string }>(sql`select ${ORG} as org`);
  const done = await stepsDone(tx, rows.map((r) => r.id));
  let prepared = 0;
  for (const r of rows) {
    const email = (r.email ?? "").trim();
    if (!email) continue;
    const step = reminderDue(localDate(r.firstShared!, territory), today, done.get(r.id) ?? 0);
    if (step === null) continue;
    const draft = await getDepotEmailDraft(tx, r.id, null, "RELANCE");
    if ("error" in draft) continue;
    const res = await prepareDepotEmail(tx, {
      orgId: ctx!.org,
      userId: null,
      folderId: r.id,
      linkId: r.linkId,
      variant: "RELANCE",
      step,
      req: { to: email, subject: draft.subject, text: draft.text, saveEmailOnClient: false },
    });
    if (!("error" in res)) prepared++;
  }
  return { prepared };
}
