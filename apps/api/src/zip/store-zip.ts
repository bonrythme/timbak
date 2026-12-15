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

/** Archive ZIP (méthode stockage) des fichiers donnés, dans l'ordre. Les noms doivent déjà être sûrs et uniques. */
export function storeZip(entries: readonly ZipEntry[], timeZone: string): Buffer {
  if (entries.length > 0xffff) throw new Error("ZIP : trop de fichiers");
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const data = Buffer.from(e.data.buffer, e.data.byteOffset, e.data.byteLength);
    const crc = crc32(data) >>> 0;
    const { time, date } = dosDateTime(e.date, timeZone);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version nécessaire
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(0, 8); // méthode 0
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); // version créatrice
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(UTF8_FLAG, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    central.push(cd, name);
    offset += 30 + name.length + data.length;
    if (offset > MAX_TOTAL) throw new Error("ZIP : archive trop grande");
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, end]);
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_NAME = 120;

/** Nom de fichier sûr dans une archive : jamais de dossier ni de remontée, ni nom réservé Windows ; emoji et accents gardés. */
export function safeZipName(raw: string): string {
  const parts = raw.split(/[\\/]+/).filter((p) => p !== "" && p !== "." && p !== "..");
  let s = parts.join("_").normalize("NFC");
  s = s.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  if (!s) s = "fichier";
  if (RESERVED.test(s)) s = `_${s}`;
  if (Array.from(s).length > MAX_NAME) {
    const dot = s.lastIndexOf(".");
    const ext = dot > 0 && s.length - dot <= 6 ? s.slice(dot) : "";
    const chars = Array.from(ext ? s.slice(0, dot) : s);
    s = chars.slice(0, MAX_NAME - ext.length).join("").trimEnd() + ext;
  }
  return s;
}

/** Départage les doublons (sans tenir compte de la casse) : « nom (2).ext », « nom (3).ext »… */
export function uniqueZipNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.map((n) => {
    const dot = n.lastIndexOf(".");
    const [base, ext] = dot > 0 ? [n.slice(0, dot), n.slice(dot)] : [n, ""];
    let out = n;
    for (let i = 2; seen.has(out.toLowerCase()); i++) out = `${base} (${i})${ext}`;
    seen.add(out.toLowerCase());
    return out;
  });
}
