import { sql } from "drizzle-orm";
import { check, foreignKey, index, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations.js";
import { users } from "./users.js";

export const pendingActionKind = pgEnum("pending_action_kind", ["EMAIL", "QUOTE_EMAIL", "INVOICE_EMAIL", "INVOICE_REMINDER", "DOCUMENT_EMAIL", "DEPOT_EMAIL", "REQUEST_REPLY"]);
export const pendingActionStatus = pgEnum("pending_action_status", ["PENDING_APPROVAL", "APPROVED", "EXECUTING", "DONE", "FAILED", "REJECTED"]);
export const pendingActionEventKind = pgEnum("pending_action_event", ["CREATED", "ADJUSTED", "APPROVED", "CANCELLED", "EXECUTING", "DONE", "FAILED", "REJECTED"]);
export const pendingActionOutcome = pgEnum("pending_action_outcome", ["REFUSE", "ERREUR", "INCERTAIN"]);

/**
 * Actions à valider (T1.2, CLAUDE.md §6 niveau 2, ADR-010, ADR-022). Lisibles et modifiables seulement par un
 * `ADMIN` de l'entreprise ou par le worker (`SYSTEM`) — politique RLS de la migration 0006. Le déclencheur
 * `pending_actions_guard` n'autorise que les transitions prévues, fige le contenu hors `PENDING_APPROVAL`
 * et interdit toute suppression.
 */
export const pendingActions = pgTable(
  "pending_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: pendingActionKind("kind").notNull(),
    payload: jsonb("payload").notNull(),
    payloadSha256: text("payload_sha256").notNull(),
    status: pendingActionStatus("status").notNull().default("PENDING_APPROVAL"),
    approvalId: uuid("approval_id"),
    approvedBy: uuid("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    executeAt: timestamp("execute_at", { withTimezone: true }),
    outcome: pendingActionOutcome("outcome"),
    source: text("source").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "pending_actions_approver_same_org_fk", columns: [t.organizationId, t.approvedBy], foreignColumns: [users.organizationId, users.id] }),
    uniqueIndex("pending_actions_org_id_uq").on(t.organizationId, t.id),
    index("pending_actions_org_status_idx").on(t.organizationId, t.status, t.createdAt),
    check("pending_actions_sha256", sql`${t.payloadSha256} ~ '^[0-9a-f]{64}$'`),
    check("pending_actions_source", sql`char_length(${t.source}) BETWEEN 1 AND 40`),
    check(
      "pending_actions_approval_fields",
      sql`CASE WHEN ${t.status} IN ('PENDING_APPROVAL', 'REJECTED')
            THEN ${t.approvalId} IS NULL AND ${t.approvedBy} IS NULL AND ${t.approvedAt} IS NULL AND ${t.executeAt} IS NULL
            ELSE ${t.approvalId} IS NOT NULL AND ${t.approvedBy} IS NOT NULL AND ${t.approvedAt} IS NOT NULL AND ${t.executeAt} IS NOT NULL END`,
    ),
    check("pending_actions_outcome", sql`(${t.status} = 'FAILED') = (${t.outcome} IS NOT NULL)`),
  ],
);

/** Historique des actions, en ajout seulement (aucune modification, aucune suppression). */
export const pendingActionEvents = pgTable(
  "pending_action_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    actionId: uuid("action_id").notNull(),
    event: pendingActionEventKind("event").notNull(),
    userId: uuid("user_id"),
    payloadSha256: text("payload_sha256").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "pending_action_events_action_same_org_fk", columns: [t.organizationId, t.actionId], foreignColumns: [pendingActions.organizationId, pendingActions.id] }),
    foreignKey({ name: "pending_action_events_user_same_org_fk", columns: [t.organizationId, t.userId], foreignColumns: [users.organizationId, users.id] }),
    index("pending_action_events_action_idx").on(t.organizationId, t.actionId, t.at),
    check("pending_action_events_sha256", sql`${t.payloadSha256} ~ '^[0-9a-f]{64}$'`),
  ],
);
