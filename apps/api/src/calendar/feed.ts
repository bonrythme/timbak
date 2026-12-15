import { createHash, createHmac } from "node:crypto";

/*
 * Flux publié des missions (T4.1, ADR-044). Le jeton est forcément dans l'adresse (Google lit le flux depuis ses
 * serveurs, sans en-tête possible) : HMAC-SHA-256 complet (32 octets, 43 caractères base64url) de l'entreprise et de la
 * version, avec une clé **dédiée** (`AGENDA_FEED_SECRET`, jamais celle qui chiffre les adresses d'agenda). La base ne
 * garde que l'empreinte SHA-256 du jeton courant. Contenu minimal : horaires et titre, rien d'autre.
 */
export function feedToken(secret: Buffer, orgId: string, keyVersion: number): string {
  return createHmac("sha256", secret).update(`agenda:${orgId}:${keyVersion}`).digest("base64url");
}

export function feedTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** `/agenda/<jeton>.ics` : tout le reste est refusé sans requête en base. */
export const FEED_FILE = /^([A-Za-z0-9_-]{43})\.ics$/;

export function feedUrl(base: string, token: string): string {
  return `${base.replace(/\/+$/, "")}/agenda/${token}.ics`;
}

export interface FeedEvent {
  uid: string;
  title: string;
  /** Instant de début et de fin, ou dates (`AAAA-MM-JJ`, fin exclusive) pour une journée entière. */
  start: Date | string;
  end: Date | string;
  allDay: boolean;
}

/** Texte d'une propriété : `\`, `;`, `,` et retours à la ligne échappés ; caractères de contrôle retirés. */
export function escapeText(s: string): string {
  return s
    .replace(/\r\n?|\n/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

/** Ligne pliée à 75 octets (RFC 5545 § 3.1), sans couper un caractère UTF-8. */
export function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, "utf8");
    const limit = out.length === 0 ? 75 : 74;
    if (bytes + n > limit) {
      out.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const day = (d: string) => d.replaceAll("-", "");

export function writeIcs(events: readonly FeedEvent[], now: Date): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Timbak//Missions//FR", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:Timbak"];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${escapeText(e.uid)}`, `DTSTAMP:${stamp(now)}`);
    if (e.allDay) lines.push(`DTSTART;VALUE=DATE:${day(e.start as string)}`, `DTEND;VALUE=DATE:${day(e.end as string)}`);
    else lines.push(`DTSTART:${stamp(e.start as Date)}`, `DTEND:${stamp(e.end as Date)}`);
    lines.push(`SUMMARY:${escapeText(e.title)}`, "TRANSP:OPAQUE", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
