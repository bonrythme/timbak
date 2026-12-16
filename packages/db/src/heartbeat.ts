import { HOME_FAMILY_ORDER, RADAR_THRESHOLDS, addDays, type HomeFamily, type RadarFacts } from "@timbak/shared";
import { sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { withdrawPendingAction } from "./pending-actions.js";

/*
 * Faits du briefing et du radar (T4.2, ADR-046), lus sous RLS. À appeler sous ADMIN ou SYSTEM seulement : un salarié lit
 * ses missions assignées en base, la protection de l'accueil est le 403 de la route. Chaque requête est bornée à
 * 20 lignes ; la décision à la minute près et les textes sont dans `packages/shared` (radarCandidates).
 */

const LIMIT = 20;
const iso = (d: Date) => d.toISOString();
const rowsOf = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => [...(await tx.execute<T & Record<string, unknown>>(q))] as T[];
const isoOf = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

export async function radarFacts(tx: Tx, now: Date, today: string): Promise<RadarFacts> {
  const T = RADAR_THRESHOLDS;
  const at = (ms: number) => `${iso(new Date(now.getTime() - ms))}`;

  // R1 — demande ouverte, pas indésirable, sans devis, reçue il y a 24 h, aucune réponse partie, validée ou à valider.
  const requests = await rowsOf<{ id: string; name: string | null; received_at: Date }>(
    tx,
    sql`SELECT r.id, r.contact_name AS name, r.received_at FROM client_requests r
        WHERE r.status IN ('NOUVELLE', 'A_TRAITER') AND r.reading_state <> 'INDESIRABLE' AND r.quote_id IS NULL
          AND r.received_at <= ${at(T.requestMs)}::timestamptz
          AND NOT EXISTS (SELECT 1 FROM pending_actions p WHERE p.kind = 'REQUEST_REPLY'
                          AND p.status IN ('PENDING_APPROVAL', 'APPROVED', 'EXECUTING', 'DONE')
                          AND p.payload->>'requestId' = r.id::text)
        ORDER BY r.received_at LIMIT ${LIMIT}`,
  );

  // R2 — réponse avec créneau partie il y a 24 à 48 h, demande toujours sans devis ni ignorée.
  const slots = await rowsOf<{ request_id: string; name: string | null; starts_at: string; ends_at: string; sent_at: Date }>(
    tx,
    sql`SELECT r.id AS request_id, r.contact_name AS name, p.payload->'slot'->>'startsAt' AS starts_at, p.payload->'slot'->>'endsAt' AS ends_at, p.updated_at AS sent_at
        FROM pending_actions p JOIN client_requests r ON r.id::text = p.payload->>'requestId'
        WHERE p.kind = 'REQUEST_REPLY' AND p.status = 'DONE' AND jsonb_typeof(p.payload->'slot') = 'object'
          AND p.updated_at <= ${at(T.slotFromMs)}::timestamptz AND p.updated_at > ${at(T.slotToMs)}::timestamptz
          AND r.quote_id IS NULL AND r.status <> 'IGNOREE'
          AND (p.payload->'slot'->>'endsAt')::timestamptz > ${now.toISOString()}::timestamptz
        ORDER BY p.updated_at LIMIT ${LIMIT}`,
  );

  // R3 — devis signé il y a 24 h à 7 jours, client avec un email, jamais envoyé ni en cours d'envoi.
  const unsent = await rowsOf<{ id: string; number: string | null; signed_at: Date }>(
    tx,
    sql`SELECT q.id, q.number, q.signed_at FROM quotes q JOIN clients c ON c.id = q.client_id
        WHERE q.status = 'SIGNE' AND btrim(coalesce(c.email, '')) <> ''
          AND q.signed_at <= ${at(T.quoteSendFromMs)}::timestamptz AND q.signed_at >= ${at(T.quoteSendToMs)}::timestamptz
          AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.entity_type = 'QUOTE' AND a.entity_id = q.id AND a.action = 'QUOTE_EMAILED')
          AND NOT EXISTS (SELECT 1 FROM pending_actions p WHERE p.kind = 'QUOTE_EMAIL'
                          AND p.status IN ('PENDING_APPROVAL', 'APPROVED', 'EXECUTING') AND p.payload->>'quoteId' = q.id::text)
        ORDER BY q.signed_at LIMIT ${LIMIT}`,
  );

  // R4 — devis signé (envoyé ou remis), pas accepté, plus valable dans 0 à 3 jours.
  const expiring = await rowsOf<{ id: string; number: string | null; valid_until: string }>(
    tx,
    sql`SELECT q.id, q.number, q.valid_until::text AS valid_until FROM quotes q
        WHERE q.status = 'SIGNE' AND q.valid_until BETWEEN ${today}::date AND ${addDays(today, T.quoteExpiryDays)}::date
        ORDER BY q.valid_until LIMIT ${LIMIT}`,
  );

  // R5 — mission ouverte dont c'est le dernier jour (l'heure de 16 h 30 est vérifiée par radarCandidates).
  const due = await rowsOf<{ id: string; title: string; has_email: boolean; scheduled_on: string | null; ends_on: string | null; status: string }>(
    tx,
    sql`SELECT m.id, m.title, btrim(coalesce(c.email, '')) <> '' AS has_email, m.scheduled_on::text AS scheduled_on, m.ends_on::text AS ends_on, m.status::text AS status
        FROM missions m LEFT JOIN clients c ON c.id = m.client_id
        WHERE m.status IN ('A_FAIRE', 'COMMENCEE') AND coalesce(m.ends_on, m.scheduled_on) = ${today}::date
        ORDER BY m.starts_at NULLS LAST, m.created_at LIMIT ${LIMIT}`,
  );

  // R6 — terminée depuis 2 jours, devis accepté, aucune facture (même brouillon) liée au devis ; acompte et avoir exclus.
  const toInvoice = await rowsOf<{ id: string; title: string; quote_id: string; closed_at: Date }>(
    tx,
    sql`SELECT m.id, m.title, m.quote_id, m.closed_at FROM missions m JOIN quotes q ON q.id = m.quote_id
        WHERE m.status = 'TERMINEE' AND m.closed_at <= ${at(T.invoiceMs)}::timestamptz AND q.status = 'ACCEPTE'
          AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.quote_id = m.quote_id AND i.kind = 'FACTURE')
        ORDER BY m.closed_at LIMIT ${LIMIT}`,
  );

  // R7 — pièce reçue d'un dossier pas rangé, dernier fichier actif reçu il y a 2 jours.
  const pieces = await rowsOf<{ id: string; folder_id: string; folder_title: string; received_at: Date }>(
    tx,
    sql`SELECT p.id, f.id AS folder_id, f.title AS folder_title, x.received_at FROM folder_pieces p
        JOIN folders f ON f.id = p.folder_id
        JOIN LATERAL (SELECT max(ff.received_at) AS received_at FROM folder_files ff
                      WHERE ff.piece_id = p.id AND ff.superseded_at IS NULL AND ff.purged_at IS NULL) x ON true
        WHERE p.status = 'RECUE' AND f.archived_at IS NULL AND x.received_at <= ${at(T.pieceMs)}::timestamptz
        ORDER BY x.received_at LIMIT ${LIMIT}`,
  );

  // R8 — missions dont une proposition du terrain attend depuis 24 h ; toutes celles en attente sont comptées (comme la fiche).
  const suggestions = await rowsOf<{ mission_id: string; title: string; n: number; oldest: Date }>(
    tx,
    sql`SELECT s.mission_id, m.title, count(*)::int AS n, min(s.created_at) AS oldest FROM mission_suggestions s
        JOIN missions m ON m.id = s.mission_id
        WHERE s.state = 'PROPOSEE' AND m.status <> 'ANNULEE'
        GROUP BY s.mission_id, m.title HAVING min(s.created_at) <= ${at(T.suggestionMs)}::timestamptz
        ORDER BY min(s.created_at) LIMIT ${LIMIT}`,
  );

  return {
    requests: requests.map((r) => ({ id: r.id, name: r.name, receivedAt: isoOf(r.received_at) })),
    slots: slots.map((r) => ({ requestId: r.request_id, name: r.name, slotStartsAt: r.starts_at, slotEndsAt: r.ends_at, sentAt: isoOf(r.sent_at) })),
    unsentQuotes: unsent.map((r) => ({ id: r.id, number: r.number, signedAt: isoOf(r.signed_at), clientHasEmail: true })),
    expiringQuotes: expiring.map((r) => ({ id: r.id, number: r.number, validUntil: r.valid_until })),
    missionsDue: due.map((r) => ({ id: r.id, title: r.title, hasEmail: r.has_email, scheduledOn: r.scheduled_on, endsOn: r.ends_on, status: r.status })),
    toInvoice: toInvoice.map((r) => ({ id: r.id, title: r.title, quoteId: r.quote_id, closedAt: isoOf(r.closed_at) })),
    pieces: pieces.map((r) => ({ id: r.id, folderId: r.folder_id, folderTitle: r.folder_title, receivedAt: isoOf(r.received_at) })),
    suggestions: suggestions.map((r) => ({ missionId: r.mission_id, title: r.title, count: Number(r.n), oldestAt: isoOf(r.oldest) })),
  };
}

/** Actions à valider (carte existante + R9) : identifiant et date, les plus anciennes d'abord. */
export async function pendingForHome(tx: Tx): Promise<{ id: string; createdAt: string }[]> {
  const rows = await rowsOf<{ id: string; created_at: Date }>(tx, sql`SELECT id, created_at FROM pending_actions WHERE status = 'PENDING_APPROVAL' ORDER BY created_at LIMIT 200`);
  return rows.map((r) => ({ id: r.id, createdAt: isoOf(r.created_at) }));
}

/** Nouvelles demandes (carte existante) : identifiants, même règle que `countNewRequests`. */
export async function newRequestIds(tx: Tx): Promise<string[]> {
  const rows = await rowsOf<{ id: string }>(tx, sql`SELECT id FROM client_requests WHERE status = 'NOUVELLE' AND reading_state <> 'INDESIRABLE' ORDER BY received_at LIMIT 200`);
  return rows.map((r) => r.id);
}

/** Missions prévues aujourd'hui (ligne du briefing) : ouvertes ou terminées, pas annulées, qui couvrent ce jour. */
export async function missionsToday(tx: Tx, today: string): Promise<number> {
  const [r] = await rowsOf<{ n: number }>(
    tx,
    sql`SELECT count(*)::int AS n FROM missions WHERE status <> 'ANNULEE' AND scheduled_on <= ${today}::date AND coalesce(ends_on, scheduled_on) >= ${today}::date`,
  );
  return Number(r?.n ?? 0);
}

/** Enregistre le briefing ou le radar du jour local : vrai si c'est la première fois (unicité par la clé primaire). */
export async function recordHeartbeatDay(tx: Tx, kind: "BRIEFING" | "RADAR", today: string): Promise<boolean> {
  const rows = await rowsOf<{ k: string }>(
    tx,
    sql`INSERT INTO heartbeat_days (organization_id, kind, local_date)
        VALUES (nullif(current_setting('app.org_id', true), '')::uuid, ${kind}, ${today}::date)
        ON CONFLICT DO NOTHING RETURNING kind AS k`,
  );
  return rows.length === 1;
}

/** Sujets masqués par ce dirigeant, encore valables aujourd'hui (`until_date` après aujourd'hui). */
export async function hiddenSubjects(tx: Tx, userId: string, today: string): Promise<{ family: HomeFamily; subject: string }[]> {
  const rows = await rowsOf<{ family: string; subject: string }>(
    tx,
    sql`SELECT family, subject FROM home_hidden_subjects WHERE user_id = ${userId}::uuid AND until_date > ${today}::date ORDER BY family, subject`,
  );
  return rows.filter((r): r is { family: HomeFamily; subject: string } => (HOME_FAMILY_ORDER as readonly string[]).includes(r.family));
}

/** Masque des sujets pour ce dirigeant jusqu'au jour `untilDate` (exclu) ; efface au passage ses masquages périmés. */
export async function hideSubjects(tx: Tx, userId: string, family: HomeFamily, subjects: readonly string[], untilDate: string, today: string): Promise<void> {
  await tx.execute(sql`DELETE FROM home_hidden_subjects WHERE user_id = ${userId}::uuid AND until_date <= ${today}::date`);
  for (const subject of new Set(subjects)) {
    await tx.execute(sql`INSERT INTO home_hidden_subjects (organization_id, user_id, family, subject, until_date)
      VALUES (nullif(current_setting('app.org_id', true), '')::uuid, ${userId}::uuid, ${family}, ${subject}, ${untilDate}::date)
      ON CONFLICT (organization_id, user_id, family, subject) DO UPDATE SET until_date = excluded.until_date`);
  }
}

/** Mission verrouillée pour [Prévenir le client] : statut et client (nom, email tel qu'enregistré). */
export async function lockMissionForNotice(tx: Tx, missionId: string): Promise<{ status: string; lastDay: string | null; clientName: string | null; clientEmail: string | null } | null> {
  const [m] = await rowsOf<{ status: string; last_day: string | null; client_name: string | null; client_email: string | null }>(
    tx,
    sql`SELECT m.status::text AS status, coalesce(m.ends_on, m.scheduled_on)::text AS last_day, c.name AS client_name, c.email AS client_email
        FROM missions m LEFT JOIN clients c ON c.id = m.client_id WHERE m.id = ${missionId}::uuid FOR UPDATE OF m`,
  );
  return m ? { status: m.status, lastDay: m.last_day, clientName: m.client_name, clientEmail: m.client_email } : null;
}

/** Message de report de cette mission créé ce jour local, s'il n'a été ni refusé ni en échec. */
export async function todaysDelayNotice(tx: Tx, source: string, dayStart: Date, dayEnd: Date): Promise<{ id: string; payloadSha256: string; status: string } | null> {
  const [a] = await rowsOf<{ id: string; payload_sha256: string; status: string }>(
    tx,
    sql`SELECT id, payload_sha256, status::text AS status FROM pending_actions
        WHERE kind = 'EMAIL' AND source = ${source} AND status NOT IN ('REJECTED', 'FAILED')
          AND created_at >= ${iso(dayStart)}::timestamptz AND created_at < ${iso(dayEnd)}::timestamptz
        ORDER BY created_at DESC LIMIT 1`,
  );
  return a ? { id: a.id, payloadSha256: a.payload_sha256, status: a.status } : null;
}

/** Mission close (terminée ou annulée) : un message de report encore « à valider » est retiré. */
export async function withdrawDelayNotices(tx: Tx, source: string): Promise<void> {
  const rows = await rowsOf<{ id: string }>(tx, sql`SELECT id FROM pending_actions WHERE kind = 'EMAIL' AND source = ${source} AND status = 'PENDING_APPROVAL'`);
  for (const r of rows) await withdrawPendingAction(tx, r.id);
}

/** Nom de l'entreprise (raison sociale sinon nom) et du dirigeant qui signe le message. */
export async function senderIdentity(tx: Tx, userId: string): Promise<{ companyName: string; senderName: string | null }> {
  const [o] = await rowsOf<{ company: string }>(tx, sql`SELECT coalesce(nullif(legal_name, ''), name) AS company FROM organizations LIMIT 1`);
  const [u] = await rowsOf<{ name: string | null }>(tx, sql`SELECT display_name AS name FROM users WHERE id = ${userId}::uuid`);
  return { companyName: o?.company ?? "", senderName: u?.name ?? null };
}
