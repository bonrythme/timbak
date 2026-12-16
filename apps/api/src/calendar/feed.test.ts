import { describe, expect, it } from "vitest";
import { escapeText, FEED_FILE, feedToken, feedTokenHash, fold, writeIcs } from "./feed.js";

const S = Buffer.alloc(32, 4);
const ORG = "0b1c7d1e-3a0e-4c5f-9d7a-2f0d2a6c1b22";

describe("jeton du flux publié", () => {
  it("32 octets en base64url (43 caractères), stable, différent par version et par entreprise", () => {
    const t = feedToken(S, ORG, 1);
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(t).toHaveLength(43);
    expect(feedToken(S, ORG, 1)).toBe(t);
    expect(feedToken(S, ORG, 2)).not.toBe(t);
    expect(feedToken(S, "1b1c7d1e-3a0e-4c5f-9d7a-2f0d2a6c1b22", 1)).not.toBe(t);
    expect(feedToken(Buffer.alloc(32, 5), ORG, 1)).not.toBe(t);
    expect(feedTokenHash(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(FEED_FILE.test(`${t}.ics`)).toBe(true);
    expect(FEED_FILE.test(`${t.slice(1)}.ics`)).toBe(false);
    expect(FEED_FILE.test(`${t}`)).toBe(false);
  });
});

describe("fichier d'agenda écrit", () => {
  const NOW = new Date("2026-12-15T06:00:00Z");
  it("événement avec heure et journée entière ; fin de ligne CRLF ; rien d'autre que les horaires et le titre", () => {
    const ics = writeIcs(
      [
        { uid: "timbak-a", title: "Chantier · Timbak", start: new Date("2026-12-17T04:30:00Z"), end: new Date("2026-12-17T06:00:00Z"), allDay: false },
        { uid: "timbak-b", title: "Chantier · Timbak", start: "2026-12-18", end: "2026-12-21", allDay: true },
      ],
      NOW,
    );
    expect(ics).toContain("DTSTART:20261217T043000Z\r\nDTEND:20261217T060000Z\r\n");
    expect(ics).toContain("DTSTART;VALUE=DATE:20261218\r\nDTEND;VALUE=DATE:20261221\r\n");
    expect(ics.split("\r\n").filter((l) => /^[A-Z-]+[:;]/.test(l)).map((l) => l.split(/[:;]/)[0])).toEqual([
      "BEGIN", "VERSION", "PRODID", "CALSCALE", "METHOD", "X-WR-CALNAME",
      "BEGIN", "UID", "DTSTAMP", "DTSTART", "DTEND", "SUMMARY", "TRANSP", "END",
      "BEGIN", "UID", "DTSTAMP", "DTSTART", "DTEND", "SUMMARY", "TRANSP", "END",
      "END",
    ]);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/\n/);
  });
  it("titre avec ; , \\ et retour à la ligne échappé ; lignes pliées à 75 octets sans couper un caractère", () => {
    expect(escapeText("a;b,c\\d\ne\r\nf\u0007")).toBe("a\\;b\\,c\\\\d\\ne\\nf");
    const long = fold(`SUMMARY:${"é".repeat(60)}`);
    for (const l of long.split("\r\n")) expect(Buffer.byteLength(l, "utf8")).toBeLessThanOrEqual(75);
    expect(long.split("\r\n ").join("")).toBe(`SUMMARY:${"é".repeat(60)}`);
    const ics = writeIcs([{ uid: "timbak-c", title: "Pose; cuisine,\nétage", start: new Date("2026-12-17T04:30:00Z"), end: new Date("2026-12-17T05:30:00Z"), allDay: false }], NOW);
    expect(ics).toContain("SUMMARY:Pose\\; cuisine\\,\\nétage\r\n");
  });
});
