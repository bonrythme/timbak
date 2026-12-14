// DÉVELOPPEMENT UNIQUEMENT (T2.5) : outils du script `dev:relances`, testés à part.
import type { Db } from "@timbak/db";
import { sql } from "drizzle-orm";

/**
 * Le script ne tourne qu'avec un accord explicite (`TIMBAK_DEV_SCRIPTS=1`), jamais en production, et seulement sur une
 * base locale : il touche à une facture émise, ce qui est interdit partout ailleurs.
 */
export function devScriptsAllowed(env: Record<string, string | undefined>): boolean {
  if (env["NODE_ENV"] === "production" || env["TIMBAK_DEV_SCRIPTS"] !== "1") return false;
  const url = env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak";
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Recule l'échéance (et l'émission) d'une facture émise pour qu'elle ait `lateDays` jours de retard à `today`. Le
 * déclencheur de gel est coupé le temps de la transaction puis remis exactement comme les migrations le posent
 * (`ENABLE ALWAYS`, migration 0012). Date d'émission bornée à l'année de son numéro.
 */
export async function backdateIssuedInvoice(db: Db, orgId: string, number: string, lateDays: number, today: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`alter table invoices disable trigger invoices_frozen`);
    const issued = sql`least(make_date(year, 12, 31), greatest(make_date(year, 1, 1), ${today}::date - ${lateDays}::int - payment_days))`;
    const moved = await tx.execute(sql`update invoices set due_on = ${today}::date - ${lateDays}::int, issued_on = ${issued},
      operation_date = least(operation_date, ${issued})
      where organization_id = ${orgId} and number = ${number} and status = 'EMISE' returning id`);
    await tx.execute(sql`alter table invoices enable always trigger invoices_frozen`);
    if (moved.length !== 1) throw new Error(`Facture ${number} introuvable ou non émise.`);
  });
}
