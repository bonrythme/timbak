import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { storeZip, streamZip, type StreamEntry } from "./store-zip.js";

/* Classeur (ADR-043) — ZIP écrit au fil de l'eau : mêmes octets que `storeZip`, un fichier lu à la fois, arrêt net. */
const TZ = "Indian/Reunion";
const at = new Date("2026-12-15T10:00:00Z");
const files = [
  { name: "Lisez-moi.pdf", data: Buffer.from("%PDF-1.7 lisez-moi") },
  { name: "Ventes/F-2026-0012.pdf", data: Buffer.from("%PDF-1.7 facture") },
  { name: "Achats/2026-12-03 - Point P.pdf", data: Buffer.from("%PDF-1.7 achat") },
];
const entries = (reads?: string[]): StreamEntry[] =>
  files.map((f) => ({
    name: f.name,
    date: at,
    read: async () => {
      reads?.push(f.name);
      return f.data;
    },
  }));

async function collect(run: (out: Writable) => Promise<void>): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (c: Buffer) => chunks.push(c));
  await run(out);
  return Buffer.concat(chunks);
}

describe("ZIP au fil de l'eau", () => {
  it("octets identiques à storeZip, archive relue par unzip -t", async () => {
    const z = await collect((out) => streamZip(entries(), out, TZ));
    expect(z.equals(storeZip(files.map((f) => ({ ...f, date: at })), TZ))).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    writeFileSync(join(dir, "a.zip"), z);
    expect(execFileSync("unzip", ["-t", join(dir, "a.zip")]).toString()).toMatch(/No errors detected/);
  });

  it("un fichier lu à la fois, dans l'ordre, au moment de l'écrire", async () => {
    const reads: string[] = [];
    const out = new PassThrough();
    const sizes: number[] = [];
    out.on("data", () => sizes.push(reads.length));
    await streamZip(entries(reads), out, TZ);
    expect(reads).toEqual(files.map((f) => f.name));
    expect(sizes[0]).toBe(1);
  });

  it("fermeture par le client : lecture arrêtée, promesse rejetée, rien de plus n'est lu", async () => {
    const reads: string[] = [];
    const ctrl = new AbortController();
    const out = new PassThrough();
    out.on("error", () => {});
    out.on("data", () => ctrl.abort());
    await expect(streamZip(entries(reads), out, TZ, ctrl.signal)).rejects.toThrow(/interrompu/);
    expect(reads.length).toBeLessThan(files.length);
    expect(out.destroyed).toBe(true);
  });

  it("sortie détruite pendant l'écriture (client parti) : arrêt sans attendre indéfiniment", async () => {
    const out = new Writable({ highWaterMark: 1, write: (_c, _e, cb) => setTimeout(cb, 5) });
    const p = streamZip(entries(), out, TZ);
    setTimeout(() => out.destroy(), 1);
    await expect(p).rejects.toThrow();
  });

  it("erreur de lecture au milieu : flux détruit (jamais un ZIP tronqué présenté comme bon)", async () => {
    const out = new PassThrough();
    out.on("error", () => {});
    out.resume();
    const bad: StreamEntry[] = [...entries().slice(0, 1), { name: "x.pdf", date: at, read: () => Promise.reject(new Error("lecture impossible")) }];
    await expect(streamZip(bad, out, TZ)).rejects.toThrow(/lecture impossible/);
    expect(out.destroyed).toBe(true);
  });
});
