// DÉVELOPPEMENT UNIQUEMENT (T1.3) : essayer l'assistant borné pour l'entreprise d'un dirigeant.
//   pnpm --filter @timbak/api dev:ia -- --email dirigeant@exemple.fr [--demande "Texte de la demande d'un client"]
//     → lance la tâche de démonstration (brouillon d'email « à valider », jamais envoyé) avec MISTRAL_MODE=fake
//       (réponses simulées) ou une vraie clé Mistral ; affiche le résultat, jamais les clés.
//   pnpm --filter @timbak/api dev:ia -- --email dirigeant@exemple.fr --spend 245
//     → ajoute une consommation fictive d'environ 245 centimes (pour voir la carte du budget).
import { parseArgs } from "node:util";
import { createDb, recordAiUsage, users, withOrgContext } from "@timbak/db";
import { CURRENT_PRICE_VERSION } from "@timbak/shared";
import { and, eq } from "drizzle-orm";
import { runAgent } from "../src/ai/run-agent.js";
import { DEMO_DRAFT_EMAIL } from "../src/ai/tasks.js";
import { createFakeLlm } from "../src/providers/llm.js";
import { createMistralLlm } from "../src/providers/mistral.js";

if (process.env["NODE_ENV"] === "production") throw new Error("Script de développement : interdit en production.");
const argv = process.argv.slice(2);
const { values } = parseArgs({
  args: argv[0] === "--" ? argv.slice(1) : argv,
  options: { email: { type: "string" }, spend: { type: "string" }, demande: { type: "string" } },
  allowPositionals: true,
});
if (!values.email) throw new Error("--email du dirigeant obligatoire.");

const { db, close } = createDb(process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak");
try {
  const [admin] = await db.select({ orgId: users.organizationId }).from(users).where(and(eq(users.email, values.email.toLowerCase()), eq(users.role, "ADMIN")));
  if (!admin) throw new Error("Aucun dirigeant avec cet email.");
  const orgId = admin.orgId;
  if (values.spend !== undefined) {
    const centimes = Number(values.spend);
    if (!Number.isSafeInteger(centimes) || centimes <= 0) throw new Error("--spend : nombre entier de centimes.");
    // Mistral Small 4 en UE : 66 000 millièmes de centime par million de jetons de sortie.
    const outputTokens = Math.ceil((centimes * 1000 * 1_000_000) / 66_000);
    await withOrgContext(db, { orgId, role: "SYSTEM" }, (tx) =>
      recordAiUsage(tx, { orgId, provider: "MISTRAL", model: "mistral-small-latest", task: "dev", inputTokens: 0, outputTokens, audioSeconds: 0, priceVersion: CURRENT_PRICE_VERSION }),
    );
    console.log(JSON.stringify({ spent: centimes }));
  } else {
    const key = process.env["MISTRAL_API_KEY"]?.trim();
    const model = process.env["MISTRAL_MODEL"]?.trim();
    const llm =
      process.env["MISTRAL_MODE"] !== "fake" && key && model
        ? createMistralLlm({ apiKey: key, model })
        : createFakeLlm([
            { step: { kind: "tool", tool: "create_draft_email", args: { to: "client@exemple.invalid", toName: "Garage Hoarau", subject: "Votre demande de devis", text: "Bonjour,\n\nMerci pour votre demande. Nous revenons vers vous très vite avec un devis.\n\nBonne journée." } } },
            { step: { kind: "final", final: { resume: "Brouillon de réponse prêt à valider" } } },
          ]);
    const result = await runAgent(
      { db, llm, now: () => new Date(), log: (e, f) => console.log(JSON.stringify({ e, ...f })) },
      { orgId, task: DEMO_DRAFT_EMAIL, untrusted: [{ origin: "email", text: values.demande ?? "Bonjour, pouvez-vous me faire un devis pour une porte d'entrée ? Merci. M. Hoarau" }] },
    );
    console.log(JSON.stringify(result));
  }
} finally {
  await close();
}
