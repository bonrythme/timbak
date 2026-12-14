// DÉVELOPPEMENT UNIQUEMENT (T2.5) : vieillit une facture émise puis lance le passage des relances pour son entreprise.
// Une facture émise est immuable : ce script recule ses dates d'échéance et d'émission (voir dev-backdate.ts), pour voir
// une relance sans attendre trois jours. Accord explicite obligatoire, base locale seulement. Usage :
//   TIMBAK_DEV_SCRIPTS=1 pnpm --filter @timbak/api dev:relances -- --email dirigeant@exemple.fr --invoice F-2026-0001 --late-days 4
// Sans --invoice : lance seulement le passage. Le passage est celui du worker (runReminderPass), à midi (UTC) du jour.
import { parseArgs } from "node:util";
import { createDb, users } from "@timbak/db";
import { and, eq } from "drizzle-orm";
import { runReminderPass } from "../src/actions/reminder-job.js";
import { backdateIssuedInvoice, devScriptsAllowed } from "./dev-backdate.js";

if (!devScriptsAllowed(process.env)) throw new Error("Script de développement : TIMBAK_DEV_SCRIPTS=1 et base locale obligatoires, jamais en production.");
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
  for (const number of values.invoice ?? []) await backdateIssuedInvoice(db, admin.orgId, number, late, now.toISOString().slice(0, 10));
  const r = await runReminderPass({ db, now: () => now, orgs: async () => [admin.orgId] });
  console.log(JSON.stringify(r));
} finally {
  await close();
}
