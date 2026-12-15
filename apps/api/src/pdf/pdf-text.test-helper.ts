import { inflateSync } from "node:zlib";

/** Pour les tests : textes écrits dans un PDF (polices standard, chaînes hexadécimales WinAnsi), page par page non séparées. */
const CP1252: Record<number, string> = { 0x80: "€", 0x8c: "Œ", 0x9c: "œ", 0x96: "–", 0x97: "—", 0x92: "’", 0x85: "…", 0x93: "“", 0x94: "”" };
export function pdfTexts(pdf: Uint8Array): string[] {
  const s = Buffer.from(pdf).toString("latin1");
  const out: string[] = [];
  // pdf-lib écrit « stream\n…\nendstream » : un « \r » juste avant appartient aux données compressées (sinon un flux
  // qui finit par l'octet 0x0D était tronqué et son texte perdu, une fois sur quelques centaines).
  const re = /stream\r?\n([\s\S]*?)\nendstream/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const raw = Buffer.from(m[1]!, "latin1");
    let content: string;
    try {
      content = inflateSync(raw).toString("latin1");
    } catch {
      content = raw.toString("latin1");
    }
    for (const t of content.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) {
      const bytes = t[1]!.match(/../g) ?? [];
      out.push(bytes.map((h) => { const c = parseInt(h, 16); return CP1252[c] ?? String.fromCharCode(c); }).join(""));
    }
  }
  return out;
}

export interface TextRun {
  text: string;
  bold: boolean;
  size: number;
  x: number;
  y: number;
}

/** Pour les tests : chaque texte écrit, avec sa police, sa taille et sa position (points, origine en bas à gauche). */
export function pdfTextRuns(pdf: Uint8Array): TextRun[] {
  const s = Buffer.from(pdf).toString("latin1");
  const out: TextRun[] = [];
  for (const m of s.matchAll(/stream\r?\n([\s\S]*?)\nendstream/g)) {
    let content: string;
    try {
      content = inflateSync(Buffer.from(m[1]!, "latin1")).toString("latin1");
    } catch {
      content = m[1]!;
    }
    for (const b of content.matchAll(/\/(Helvetica(?:-Bold)?)-\d+ ([\d.]+) Tf[\s\S]*?1 0 0 1 ([\d.-]+) ([\d.-]+) Tm\s*<([0-9A-Fa-f]*)> Tj/g)) {
      const bytes = b[5]!.match(/../g) ?? [];
      const text = bytes.map((h) => { const c = parseInt(h, 16); return CP1252[c] ?? String.fromCharCode(c); }).join("");
      out.push({ text, bold: b[1] === "Helvetica-Bold", size: Number(b[2]), x: Number(b[3]), y: Number(b[4]) });
    }
  }
  return out;
}
