// DÉVELOPPEMENT UNIQUEMENT (T3.3 PR 2b) : recule la date du premier envoi du lien des dossiers ouverts d'une entreprise,
// puis lance le passage des relances de dossiers incomplets, pour voir une relance J+3 / J+7 sans attendre.
// Base locale seulement, TIMBAK_DEV_SCRIPTS=1 obligatoire. Usage :
//   TIMBAK_DEV_SCRIPTS=1 pnpm --filter @timbak/api dev:relances-dossiers -- --email dirigeant@exemple.fr --days 3
// Le passage est celui du worker (runFolderReminderPass), à midi (UTC) du jour.
import { parseArgs } from "node:util";
import { createDb, users } from "@timbak/db";
import { and, eq, sql } from "drizzle-orm";
import { runFolderReminderPass } from "../src/folders/reminder-pass.js";
import { devScriptsAllowed } from "./dev-backdate.js";

if (!devScriptsAllowed(process.env)) throw new Error("Script de développement : TIMBAK_DEV_SCRIPTS=1 et base locale obligatoires, jamais en production.");
const argv = process.argv.slice(2);
const { values } = parseArgs({ args: argv[0] === "--" ? argv.slice(1) : argv, options: { email: { type: "string" }, days: { type: "string" } }, allowPositionals: true });
if (!values.email) throw new Error("--email du dirigeant obligatoire.");
const days = Number(values.days ?? "3");
if (!Number.isInteger(days) || days < 0 || days > 60) throw new Error("--days : nombre de jours entre 0 et 60.");

const { db, close } = createDb(process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak");
try {
  const [admin] = await db.select({ orgId: users.organizationId }).from(users).where(and(eq(users.email, values.email.toLowerCase()), eq(users.role, "ADMIN")));
  if (!admin) throw new Error("Aucun dirigeant avec cet email.");
  await db.execute(sql`update folders set first_link_shared_at = first_link_shared_at - make_interval(days => ${days})
    where organization_id = ${admin.orgId} and archived_at is null and first_link_shared_at is not null`);
  const now = new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`);
  const r = await runFolderReminderPass({ db, now: () => now, orgs: async () => [admin.orgId] });
  console.log(JSON.stringify(r));
} finally {
  await close();
}
