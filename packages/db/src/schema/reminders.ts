import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, pgTable, smallint, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { invoices } from "./invoices.js";
import { organizations } from "./organizations.js";
import { pendingActions } from "./pending-actions.js";
import { users } from "./users.js";

/**
 * T2.5 (ADR-035) — une ligne par relance préparée (étape 1 = J+3, 2 = J+10, 3 = J+20). Ajout seulement :
 * la consommation d'une étape se lit sur l'état de l'action liée (`pending_actions`).
 */
export const invoiceReminders = pgTable(
  "invoice_reminders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    step: smallint("step").notNull(),
    actionId: uuid("action_id").notNull(),
    preparedOn: date("prepared_on", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "invoice_reminders_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    foreignKey({ name: "invoice_reminders_action_same_org_fk", columns: [t.organizationId, t.actionId], foreignColumns: [pendingActions.organizationId, pendingActions.id] }),
    uniqueIndex("invoice_reminders_action_uq").on(t.actionId),
    index("invoice_reminders_invoice_idx").on(t.organizationId, t.invoiceId),
    check("invoice_reminders_step", sql`${t.step} BETWEEN 1 AND 3`),
  ],
);

/** Arrêt / reprise des relances d'une facture, par le dirigeant : historique en ajout seulement, la dernière ligne fait foi. */
export const invoiceReminderStops = pgTable(
  "invoice_reminder_stops",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    stopped: boolean("stopped").notNull(),
    by: uuid("by").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "invoice_reminder_stops_invoice_same_org_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    foreignKey({ name: "invoice_reminder_stops_user_same_org_fk", columns: [t.organizationId, t.by], foreignColumns: [users.organizationId, users.id] }),
    index("invoice_reminder_stops_invoice_idx").on(t.organizationId, t.invoiceId, t.at),
  ],
);
