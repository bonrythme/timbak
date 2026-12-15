// DÉVELOPPEMENT UNIQUEMENT (T3.2 étape 2) : vieillit de 91 jours la mise par écrit des vocaux d'une mission, puis lance
// la purge des vocaux (celle du worker, 03:00 Paris) pour son entreprise, pour voir « Vocal effacé (90 jours), texte gardé »
// sans attendre trois mois. Base locale seulement. Usage :
//   TIMBAK_DEV_SCRIPTS=1 pnpm --filter @timbak/api dev:purge-vocaux -- --email dirigeant@exemple.fr --mission <id>
import { parseArgs } from "node:util";
import { createDb, users } from "@timbak/db";
import { and, eq, sql } from "drizzle-orm";
import { runVocalPurge } from "../src/field-ai/jobs.js";
import { devScriptsAllowed } from "./dev-backdate.js";

if (!devScriptsAllowed(process.env)) throw new Error("Script de développement : TIMBAK_DEV_SCRIPTS=1 et base locale obligatoires, jamais en production.");
const argv = process.argv.slice(2);
const { values } = parseArgs({ args: argv[0] === "--" ? argv.slice(1) : argv, options: { email: { type: "string" }, mission: { type: "string" } }, allowPositionals: true });
if (!values.email || !values.mission) throw new Error("--email du dirigeant et --mission obligatoires.");

const { db, close } = createDb(process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak");
try {
  const [admin] = await db.select({ orgId: users.organizationId }).from(users).where(and(eq(users.email, values.email.toLowerCase()), eq(users.role, "ADMIN")));
  if (!admin) throw new Error("Aucun dirigeant avec cet email.");
  const aged = await db.execute(sql`
    update field_report_transcripts t set transcribed_at = now() - interval '91 days'
    from field_reports r
    where r.id = t.report_id and r.organization_id = ${admin.orgId} and t.organization_id = ${admin.orgId}
      and r.mission_id = ${values.mission} and t.status = 'FAITE'
    returning t.report_id`);
  const r = await runVocalPurge({ db, now: () => new Date(), orgs: async () => [admin.orgId] });
  console.log(JSON.stringify({ aged: aged.length, ...r }));
} finally {
  await close();
}
