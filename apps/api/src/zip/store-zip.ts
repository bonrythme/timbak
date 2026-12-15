import type { Writable } from "node:stream";
import { crc32 } from "node:zlib";

/*
 * ZIP « stockage » maison (T3.3 PR 2b, tâche 11, ADR-042), sans dépendance, réutilisable par « Classeur » : méthode 0
 * (aucune compression, les PDF et JPEG le sont déjà), `zlib.crc32`, noms en UTF-8 (bit 11), dates DOS au fuseau du
 * territoire. Pas de ZIP64 : le total est borné bien en dessous de 4 Go par l'appelant (un dossier ≤ 200 Mo).
 */
export interface ZipEntry {
  name: string;
  data: Uint8Array;
  date: Date;
}

const MAX_TOTAL = 0xffff_fff0;
const UTF8_FLAG = 0x0800;

function dosDateTime(d: Date, timeZone: string): { time: number; date: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<string, number>;
  const year = Math.min(2107, Math.max(1980, parts.year!));
  return {
    time: (parts.hour! << 11) | (parts.minute! << 5) | Math.floor(parts.second! / 2),
    date: ((year - 1980) << 9) | (parts.month! << 5) | parts.day!,
  };
}

interface Header {
  name: Buffer;
  crc: number;
  size: number;
  time: number;
  date: number;
}

function localHeader(h: Header): Buffer {
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // version nécessaire
  local.writeUInt16LE(UTF8_FLAG, 6);
  local.writeUInt16LE(0, 8); // méthode 0
  local.writeUInt16LE(h.time, 10);
  local.writeUInt16LE(h.date, 12);
  local.writeUInt32LE(h.crc, 14);
  local.writeUInt32LE(h.size, 18);
  local.writeUInt32LE(h.size, 22);
  local.writeUInt16LE(h.name.length, 26);
  local.writeUInt16LE(0, 28);
  return local;
}

function centralHeader(h: Header, offset: number): Buffer {
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4); // version créatrice
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(UTF8_FLAG, 8);
  cd.writeUInt16LE(0, 10);
  cd.writeUInt16LE(h.time, 12);
  cd.writeUInt16LE(h.date, 14);
  cd.writeUInt32LE(h.crc, 16);
  cd.writeUInt32LE(h.size, 20);
  cd.writeUInt32LE(h.size, 24);
  cd.writeUInt16LE(h.name.length, 28);
  cd.writeUInt32LE(offset, 42);
  return Buffer.concat([cd, h.name]);
}

function endRecord(count: number, cdSize: number, cdOffset: number): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(cdOffset, 16);
  return end;
}

function header(name: string, data: Buffer, at: Date, timeZone: string): Header {
  return { name: Buffer.from(name, "utf8"), crc: crc32(data) >>> 0, size: data.length, ...dosDateTime(at, timeZone) };
}
const asBuffer = (d: Uint8Array) => Buffer.from(d.buffer, d.byteOffset, d.byteLength);

/** Archive ZIP (méthode stockage) des fichiers donnés, dans l'ordre. Les noms doivent déjà être sûrs et uniques. */
export function storeZip(entries: readonly ZipEntry[], timeZone: string): Buffer {
  if (entries.length > 0xffff) throw new Error("ZIP : trop de fichiers");
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = asBuffer(e.data);
    const h = header(e.name, data, e.date, timeZone);
    locals.push(localHeader(h), h.name, data);
    central.push(centralHeader(h, offset));
    offset += 30 + h.name.length + data.length;
    if (offset > MAX_TOTAL) throw new Error("ZIP : archive trop grande");
  }
  const cdBuf = Buffer.concat(central);
  return Buffer.concat([...locals, cdBuf, endRecord(entries.length, cdBuf.length, offset)]);
}

/** Fichier à écrire au fil de l'eau : ses octets ne sont lus qu'au moment de l'écrire (`read`). */
export interface StreamEntry {
  name: string;
  date: Date;
  read: () => Promise<Uint8Array>;
}

/** Écrit dans `out` en respectant la contre-pression ; rejette si la sortie se ferme (client parti) avant. */
async function put(out: Writable, chunk: Buffer, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || out.destroyed) throw new Error("ZIP : envoi interrompu");
  if (out.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const done = (err?: Error) => {
      out.off("drain", ok);
      out.off("close", closed);
      out.off("error", closed);
      signal?.removeEventListener("abort", aborted);
      if (err) reject(err);
      else resolve();
    };
    const ok = () => done();
    const closed = () => done(new Error("ZIP : envoi interrompu"));
    const aborted = () => done(new Error("ZIP : envoi interrompu"));
    out.once("drain", ok);
    out.once("close", closed);
    out.once("error", closed);
    signal?.addEventListener("abort", aborted, { once: true });
  });
}

/**
 * ZIP « stockage » écrit au fil de l'eau (Classeur, ADR-043) : chaque fichier est lu, son en-tête puis ses octets
 * envoyés, puis on passe au suivant ; répertoire central à la fin. Mémoire ≈ le plus gros fichier. Mêmes octets que
 * `storeZip`. Toute erreur (lecture, client parti, `signal` levé) détruit `out` : jamais une archive tronquée qui aurait
 * l'air bonne. La taille totale est contrôlée AVANT par l'appelant (`zipSize`) ; la borne ici n'est qu'une sûreté.
 */
export async function streamZip(entries: Iterable<StreamEntry> | AsyncIterable<StreamEntry>, out: Writable, timeZone: string, signal?: AbortSignal): Promise<void> {
  const central: Buffer[] = [];
  let offset = 0;
  let count = 0;
  try {
    for await (const e of entries) {
      if (signal?.aborted) throw new Error("ZIP : envoi interrompu");
      if (++count > 0xffff) throw new Error("ZIP : trop de fichiers");
      const data = asBuffer(await e.read());
      const h = header(e.name, data, e.date, timeZone);
      if (offset + 30 + h.name.length + data.length > MAX_TOTAL) throw new Error("ZIP : archive trop grande");
      await put(out, Buffer.concat([localHeader(h), h.name]), signal);
      await put(out, data, signal);
      central.push(centralHeader(h, offset));
      offset += 30 + h.name.length + data.length;
    }
    const cdBuf = Buffer.concat(central);
    await put(out, Buffer.concat([cdBuf, endRecord(count, cdBuf.length, offset)]), signal);
    out.end();
  } catch (err) {
    out.destroy(err instanceof Error ? err : new Error(String(err)));
    throw err;
  }
}

/** Noms sûrs et uniques : logique pure partagée (Classeur, ADR-043). */
export { safeZipName, uniqueZipNames } from "@timbak/shared";
