import { parseInWorker } from "../src/calendar/parse-isolated.js";

/* Vérifié par parse-isolated.test.ts (lancé avec tsx, comme le worker) : lecture normale, puis fil arrêté au-delà du temps. */
const cal = (...e: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...e, "END:VCALENDAR", ""].join("\r\n");
const ev = (i: number) => ["BEGIN:VEVENT", `UID:e${i}`, "DTSTART:20261216T080000Z", "DTEND:20261216T090000Z", "RRULE:FREQ=DAILY", "END:VEVENT"].join("\r\n");
const W = { from: new Date("2026-12-14T00:00:00Z"), to: new Date("2027-04-30T00:00:00Z") };
const ok = await parseInWorker(cal(ev(0)), W, "REUNION");
const t0 = Date.now();
const slow = await parseInWorker(cal(...Array.from({ length: 40 }, (_, i) => ev(i))), W, "REUNION", 30);
console.log(JSON.stringify({ ok: ok.ok && ok.busy.length, slow, slowMs: Date.now() - t0 }));
