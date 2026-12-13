import { inflateSync } from "node:zlib";

/** Pour les tests : textes écrits dans un PDF (polices standard, chaînes hexadécimales WinAnsi), page par page non séparées. */
const CP1252: Record<number, string> = { 0x80: "€", 0x8c: "Œ", 0x9c: "œ", 0x96: "–", 0x97: "—", 0x92: "’", 0x85: "…", 0x93: "“", 0x94: "”" };
export function pdfTexts(pdf: Uint8Array): string[] {
  const s = Buffer.from(pdf).toString("latin1");
  const out: string[] = [];
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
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
