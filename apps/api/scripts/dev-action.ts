// DÉVELOPPEMENT UNIQUEMENT (T1.2) : ajoute une action « email » à valider pour l'entreprise d'un dirigeant.
// Aucune route ne crée d'action ; ce script écrit directement en base. Usage :
//   pnpm --filter @timbak/api dev:action -- --email dirigeant@exemple.fr [--text "Texte de l'email"]
// Destinataire par défaut en « .invalid » (jamais livrable) ; --to pour un essai réel.
import { parseArgs } from "node:util";
import { createDb, createPendingAction, users, withOrgContext } from "@timbak/db";
import { and, eq } from "drizzle-orm";

if (process.env["NODE_ENV"] === "production") throw new Error("Script de développement : interdit en production.");
// `pnpm … dev:action -- --email …` transmet le « -- » tel quel : on l'ignore.
const argv = process.argv.slice(2);
const { values } = parseArgs({ args: argv[0] === "--" ? argv.slice(1) : argv, options: { email: { type: "string" }, text: { type: "string" }, to: { type: "string" } }, allowPositionals: true });
if (!values.email) throw new Error("--email du dirigeant obligatoire.");

const { db, close } = createDb(process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak");
try {
  const [admin] = await db.select({ orgId: users.organizationId }).from(users).where(and(eq(users.email, values.email.toLowerCase()), eq(users.role, "ADMIN")));
  if (!admin) throw new Error("Aucun dirigeant avec cet email.");
  const payload = {
    to: values.to ?? "client@exemple.invalid",
    toName: "Garage Hoarau",
    subject: "Votre devis du 12 décembre",
    text: values.text ?? "Bonjour,\n\nVous trouverez ci-joint notre devis pour les travaux discutés.\nN'hésitez pas à revenir vers nous pour toute question.\n\nBonne journée.",
  };
  const { id } = await withOrgContext(db, { orgId: admin.orgId, role: "SYSTEM" }, (tx) => createPendingAction(tx, { orgId: admin.orgId, kind: "EMAIL", payload, source: "dev" }));
  console.log(JSON.stringify({ id }));
} finally {
  await close();
}
