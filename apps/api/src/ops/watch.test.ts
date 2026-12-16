import { describe, expect, it } from "vitest";
import { createFakeSender } from "../providers/email.js";
import type { S3, S3Object } from "./s3.js";
import { latestComplete, watchBackups } from "./watch.js";

/* T4.3 1a (ADR-047) — contrôle de silence sur la machine de contrôle : jamais silencieux, une seule tâche. */
const H = 3_600_000;
// Mardi 15/12/2026 09:00 heure de Paris (08:00 UTC) ; lundi 14/12/2026.
const TUESDAY = new Date("2026-12-15T08:00:00Z");
const MONDAY = new Date("2026-12-14T08:00:00Z");
const pair = (stem: string, at: Date, size = 1234): S3Object[] => [
  { key: `daily/${stem}.dump.age`, lastModified: at, size },
  { key: `daily/${stem}.manifest.age`, lastModified: new Date(at.getTime() + 1000), size: 300 },
];
const s3Of = (objects: S3Object[] | Error): S3 => ({
  put: async () => {},
  get: async () => {},
  list: async () => {
    if (objects instanceof Error) throw objects;
    return objects;
  },
});
function run(objects: S3Object[] | Error, now = TUESDAY, failEmail = false) {
  const email = createFakeSender();
  const sender = failEmail ? { ...email, sendEmail: async () => ({ ok: false as const, outcome: "ERREUR" as const }) } : email;
  return { email, result: watchBackups({ s3: s3Of(objects), email: sender, operatorEmail: "exploitant@exemple.fr", now: () => now }) };
}

describe("latestComplete", () => {
  it("une copie vide (0 octet) ne compte pas", () => {
    const empty = pair("2026-12-15/vide", new Date(TUESDAY.getTime() - H), 0);
    const good = pair("2026-12-14/ok", new Date(TUESDAY.getTime() - 20 * H));
    expect(latestComplete([...good, ...empty])?.dump).toBe("daily/2026-12-14/ok.dump.age");
  });
  it("une sauvegarde compte seulement si son manifeste existe", () => {
    const older = pair("2026-12-13/a", new Date(TUESDAY.getTime() - 30 * H));
    const lone = { key: "daily/2026-12-15/b.dump.age", lastModified: new Date(TUESDAY.getTime() - H), size: 10 };
    expect(latestComplete([...older, lone])?.dump).toBe("daily/2026-12-13/a.dump.age");
    expect(latestComplete([lone])).toBeNull();
    expect(latestComplete([])).toBeNull();
  });
});

describe("watchBackups", () => {
  it("dernière sauvegarde complète il y a 25 h 59 : OK, rien envoyé un mardi", async () => {
    const { email, result } = run(pair("2026-12-14/a", new Date(TUESDAY.getTime() - 26 * H + 61_000)));
    expect(await result).toBe("OK");
    expect(email.sentEmails).toEqual([]);
  });
  it("il y a 26 h 01 : ALERTE et email", async () => {
    const { email, result } = run(pair("2026-12-14/a", new Date(TUESDAY.getTime() - 26 * H - 61_000)));
    expect(await result).toBe("ALERTE");
    expect(email.sentEmails[0]!.subject).toBe("Sauvegarde Timbak : aucune sauvegarde depuis plus de 26 h");
  });
  it("fichier récent sans manifeste, dernière complète vieille de 30 h : ALERTE", async () => {
    const { result } = run([...pair("2026-12-14/a", new Date(TUESDAY.getTime() - 30 * H)), { key: "daily/2026-12-15/b.dump.age", lastModified: new Date(TUESDAY.getTime() - H), size: 10 }]);
    expect(await result).toBe("ALERTE");
  });
  it("compartiment vide : ALERTE", async () => {
    const { email, result } = run([]);
    expect(await result).toBe("ALERTE");
    expect(email.sentEmails).toHaveLength(1);
  });
  it("stockage illisible : ALERTE (jamais silencieux), sans détail technique", async () => {
    const { email, result } = run(new Error("stockage : liste refusée (403)"));
    expect(await result).toBe("ALERTE");
    expect(email.sentEmails[0]!.subject).toBe("Sauvegarde Timbak : stockage illisible");
    expect(email.sentEmails[0]!.text).toContain("403");
  });
  it("lundi et tout va bien : un email « tout va bien » avec la date et la taille", async () => {
    const { email, result } = run(pair("2026-12-14/a", new Date(MONDAY.getTime() - 6 * H), 52_428_800), MONDAY);
    expect(await result).toBe("OK");
    expect(email.sentEmails).toHaveLength(1);
    expect(email.sentEmails[0]!.subject).toBe("Sauvegardes Timbak : tout va bien");
    expect(email.sentEmails[0]!.text).toContain("50 Mo");
    expect(email.sentEmails[0]!.text).toContain("14/12/2026");
  });
  it("lundi avec alerte : seulement l'alerte", async () => {
    const { email, result } = run([], MONDAY);
    expect(await result).toBe("ALERTE");
    expect(email.sentEmails.map((m) => m.subject)).toEqual(["Sauvegarde Timbak : aucune sauvegarde depuis plus de 26 h"]);
  });
  it("alerte qui ne part pas : erreur (la tâche sort en 1)", async () => {
    await expect(run([], TUESDAY, true).result).rejects.toThrow("email d'exploitation non parti");
  });
});
