// DÉVELOPPEMENT UNIQUEMENT (T2.5) : vieillit une facture émise puis lance le passage des relances pour son entreprise.
// Une facture émise est immuable : ce script recule ses dates d'émission et d'échéance en coupant le déclencheur de gel
// le temps de la transaction (propriétaire de la table en développement), pour voir une relance sans attendre trois jours. Usage :
//   pnpm --filter @timbak/api dev:relances -- --email dirigeant@exemple.fr --invoice F-2026-0001 --late-days 4
// Sans --invoice : lance seulement le passage. Le passage est celui du worker (runReminderPass), à midi (UTC) du jour.
import { parseArgs } from "node:util";
import { createDb, users } from "@timbak/db";
import { and, eq, sql } from "drizzle-orm";
import { runReminderPass } from "../src/actions/reminder-job.js";

if (process.env["NODE_ENV"] === "production") throw new Error("Script de développement : interdit en production.");
const argv = process.argv.slice(2);
const { values } = parseArgs({
  args: argv[0] === "--" ? argv.slice(1) : argv,
  options: { email: { type: "string" }, invoice: { type: "string", multiple: true }, "late-days": { type: "string" } },
  allowPositionals: true,
});
if (!values.email) throw new Error("--email du dirigeant obligatoire.");
const late = Number(values["late-days"] ?? "4");
if (!Number.isInteger(late) || late < 0 || late > 400) throw new Error("--late-days : nombre de jours entre 0 et 400.");

const { db, close } = createDb(process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak");
try {
  const [admin] = await db.select({ orgId: users.organizationId }).from(users).where(and(eq(users.email, values.email.toLowerCase()), eq(users.role, "ADMIN")));
  if (!admin) throw new Error("Aucun dirigeant avec cet email.");
  const now = new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`);
  for (const number of values.invoice ?? []) {
    await db.transaction(async (tx) => {
      await tx.execute(sql`alter table invoices disable trigger invoices_frozen`);
      const moved = await tx.execute(sql`update invoices set due_on = ${now.toISOString().slice(0, 10)}::date - ${late}::int,
        issued_on = greatest(make_date(year, 1, 1), ${now.toISOString().slice(0, 10)}::date - ${late}::int - payment_days),
        operation_date = least(operation_date, greatest(make_date(year, 1, 1), ${now.toISOString().slice(0, 10)}::date - ${late}::int - payment_days))
        where organization_id = ${admin.orgId} and number = ${number} and status = 'EMISE' returning id`);
      await tx.execute(sql`alter table invoices enable trigger invoices_frozen`);
      if (moved.length !== 1) throw new Error(`Facture ${number} introuvable ou non émise.`);
    });
  }
  const r = await runReminderPass({ db, now: () => now, orgs: async () => [admin.orgId] });
  console.log(JSON.stringify(r));
} finally {
  await close();
}
