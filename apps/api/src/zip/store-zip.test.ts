import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { safeZipName, storeZip, uniqueZipNames } from "./store-zip.js";

/* T3.3 PR 2b, tâche 11 — ZIP « stockage » maison (méthode 0), relu par un lecteur indépendant écrit ici. */
interface Read {
  name: string;
  data: Buffer;
  utf8: boolean;
  dosTime: number;
  dosDate: number;
}
function readZip(z: Buffer): Read[] {
  const eocd = z.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(eocd).toBeGreaterThan(-1);
  const count = z.readUInt16LE(eocd + 10);
  const cdSize = z.readUInt32LE(eocd + 12);
  let off = z.readUInt32LE(eocd + 16);
  expect(off + cdSize).toBe(eocd);
  const out: Read[] = [];
  for (let i = 0; i < count; i++) {
    expect(z.readUInt32LE(off)).toBe(0x02014b50);
    const flags = z.readUInt16LE(off + 8);
    expect(z.readUInt16LE(off + 10)).toBe(0); // méthode 0 : stockage
    const dosTime = z.readUInt16LE(off + 12);
    const dosDate = z.readUInt16LE(off + 14);
    const crc = z.readUInt32LE(off + 16);
    const size = z.readUInt32LE(off + 20);
    expect(z.readUInt32LE(off + 24)).toBe(size);
    const nameLen = z.readUInt16LE(off + 28);
    const extraLen = z.readUInt16LE(off + 30);
    const commentLen = z.readUInt16LE(off + 32);
    const local = z.readUInt32LE(off + 42);
    const name = z.subarray(off + 46, off + 46 + nameLen).toString("utf8");
    expect(z.readUInt32LE(local)).toBe(0x04034b50);
    expect(z.readUInt32LE(local + 14)).toBe(crc);
    const lName = z.readUInt16LE(local + 26);
    const lExtra = z.readUInt16LE(local + 28);
    expect(z.subarray(local + 30, local + 30 + lName).toString("utf8")).toBe(name);
    const data = z.subarray(local + 30 + lName + lExtra, local + 30 + lName + lExtra + size);
    expect(crc32(data) >>> 0).toBe(crc);
    out.push({ name, data: Buffer.from(data), utf8: (flags & 0x800) !== 0, dosTime, dosDate });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("ZIP stockage maison", () => {
  it("octets identiques, CRC justes, noms en UTF-8 (bit 11), relu aussi par python3 -m zipfile -t", () => {
    const a = Buffer.from("%PDF-1.7 avis");
    const b = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0xff, 0xd9]);
    const z = storeZip([
      { name: "01 - Avis d'imposition.pdf", data: a, date: new Date("2026-12-15T10:00:00Z") },
      { name: "02 - Photo du compteur é.jpg", data: b, date: new Date("2026-12-15T10:00:00Z") },
    ], "Indian/Reunion");
    const r = readZip(z);
    expect(r.map((x) => x.name)).toEqual(["01 - Avis d'imposition.pdf", "02 - Photo du compteur é.jpg"]);
    expect(r.map((x) => sha(x.data))).toEqual([sha(a), sha(b)]);
    expect(r.every((x) => x.utf8)).toBe(true);
    // 10:00 UTC = 14:00 à La Réunion ; date DOS : (2026-1980)<<9 | 12<<5 | 15.
    expect(r[0]!.dosTime).toBe((14 << 11) | (0 << 5) | 0);
    expect(r[0]!.dosDate).toBe(((2026 - 1980) << 9) | (12 << 5) | 15);
    let python = true;
    try {
      execFileSync("python3", ["--version"], { stdio: "ignore" });
    } catch {
      python = false;
    }
    if (python) {
      const dir = mkdtempSync(join(tmpdir(), "zip-"));
      writeFileSync(join(dir, "t.zip"), z);
      expect(execFileSync("python3", ["-I", "-m", "zipfile", "-t", join(dir, "t.zip")]).toString()).toMatch(/Done testing/);
    }
  });

  it("ZIP vide : seulement la fin de répertoire, toujours lisible", () => {
    expect(readZip(storeZip([], "Europe/Paris"))).toEqual([]);
  });

  it("noms piégés neutralisés : chemins, noms réservés Windows, caractères interdits, emoji gardé, longueur bornée", () => {
    expect(safeZipName("../../etc/passwd")).toBe("etc_passwd");
    expect(safeZipName("..\\..\\x.pdf")).toBe("x.pdf");
    expect(safeZipName("CON")).toBe("_CON");
    expect(safeZipName("con.txt")).toBe("_con.txt");
    expect(safeZipName('a<b>c:"d|e?f*g')).toBe("a_b_c__d_e_f_g");
    expect(safeZipName("Facture 🧾 été")).toBe("Facture 🧾 été");
    expect(safeZipName("   ")).toBe("fichier");
    expect(safeZipName("x".repeat(300) + ".pdf").length).toBeLessThanOrEqual(120);
    expect(safeZipName("x".repeat(300) + ".pdf").endsWith(".pdf")).toBe(true);
    expect(safeZipName("trop.  ")).toBe("trop");
  });

  it("doublons départagés sans tenir compte de la casse", () => {
    expect(uniqueZipNames(["a.pdf", "A.pdf", "a.pdf", "b.jpg"])).toEqual(["a.pdf", "A (2).pdf", "a (3).pdf", "b.jpg"]);
  });
});
