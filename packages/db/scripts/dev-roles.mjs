// DÉVELOPPEMENT UNIQUEMENT : crée ou met à jour le rôle `timbak_app` (utile si le volume Docker date de T0.1).
import { readFile } from "node:fs/promises";
import postgres from "postgres";

const url = process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak";
if (process.env["NODE_ENV"] === "production") {
  console.error("Refusé : ce script est réservé au développement.");
  process.exit(1);
}
const sql = postgres(url, { max: 1 });
const script = await readFile(new URL("./dev-roles.sql", import.meta.url), "utf8");
await sql.unsafe(script);
await sql.end();
console.log("Rôle timbak_app prêt (développement).");
