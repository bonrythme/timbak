import { notify } from "./backup.js";
import type { EmailSender } from "../providers/email.js";
import type { S3, S3Object } from "./s3.js";

/**
 * Contrôle de silence (T4.3 1a, ADR-047), sur la machine de contrôle chaque jour à 09:00 (heure de Paris) :
 * aucune sauvegarde COMPLÈTE (fichier + manifeste) depuis plus de 26 h, ou stockage illisible → alerte.
 * Le lundi, si tout va bien, un email « tout va bien » : son absence signale une machine de contrôle en panne.
 */
export const SILENCE_LIMIT_MS = 26 * 3_600_000;

export function latestComplete(objects: S3Object[]): { dump: string; manifest: string; at: Date; size: number } | null {
  const byKey = new Map(objects.map((o) => [o.key, o]));
  let best: { dump: string; manifest: string; at: Date; size: number } | null = null;
  for (const o of objects) {
    if (!o.key.endsWith(".manifest.age")) continue;
    const dump = byKey.get(o.key.replace(/\.manifest\.age$/, ".dump.age"));
    if (!dump || dump.size === 0) continue;
    if (!best || o.lastModified > best.at) best = { dump: dump.key, manifest: o.key, at: o.lastModified, size: dump.size };
  }
  return best;
}

const parisDay = (d: Date) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
const parisTime = (d: Date) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }).format(d);
const isMondayInParis = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", weekday: "short" }).format(d) === "Mon";
export const megabytes = (bytes: number) => `${Math.round(bytes / 1_048_576).toLocaleString("fr-FR")} Mo`;

export async function watchBackups(deps: { s3: S3; email: EmailSender; operatorEmail: string; now: () => Date }): Promise<"OK" | "ALERTE"> {
  const now = deps.now();
  let objects: S3Object[];
  try {
    objects = await deps.s3.list("daily/");
  } catch (e) {
    const why = e instanceof Error && e.message.startsWith("stockage :") ? e.message : "stockage : erreur inconnue";
    await notify(deps.email, deps.operatorEmail, "Sauvegarde Timbak : stockage illisible", `La machine de contrôle n'a pas pu lire les sauvegardes (${why}).\nVérifiez la clé de lecture et le compartiment chez Scaleway.`);
    return "ALERTE";
  }
  const last = latestComplete(objects);
  if (!last || now.getTime() - last.at.getTime() > SILENCE_LIMIT_MS) {
    const since = last ? `La dernière sauvegarde complète date du ${parisDay(last.at)} à ${parisTime(last.at)} (heure de Paris).` : "Aucune sauvegarde complète n'a été trouvée.";
    await notify(deps.email, deps.operatorEmail, "Sauvegarde Timbak : aucune sauvegarde depuis plus de 26 h", `${since}\nVérifiez le serveur et la tâche « timbak-ops backup » dans Coolify.`);
    return "ALERTE";
  }
  if (isMondayInParis(now)) {
    await notify(
      deps.email,
      deps.operatorEmail,
      "Sauvegardes Timbak : tout va bien",
      `Dernière sauvegarde complète : ${parisDay(last.at)} à ${parisTime(last.at)} (heure de Paris), ${megabytes(last.size)}.\nCet email arrive chaque lundi : s'il manque, la machine de contrôle est arrêtée.`,
    );
  }
  return "OK";
}
