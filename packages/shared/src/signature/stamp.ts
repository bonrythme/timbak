export interface StampIdentity {
  legalName: string;
  addressLine1: string;
  addressLine2: string | null;
  postalCode: string;
  city: string;
  siret: string | null;
}

const NAME_LINE = 32;
const ADDRESS_LINE = 44;

function xml(v: string): string {
  // Caractères interdits en XML retirés : sinon l'image entière serait illisible.
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
}

/** Coupe en lignes de `max` caractères au plus (mots entiers si possible) ; « … » si le texte dépasse. */
function wrap(text: string, max: number, lines: number): string[] {
  const out: string[] = [];
  let rest = text.replace(/\s+/g, " ").trim();
  while (rest && out.length < lines) {
    if (rest.length <= max) {
      out.push(rest);
      rest = "";
      break;
    }
    const cut = rest.lastIndexOf(" ", max);
    const at = cut > max / 2 ? cut : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) {
    const last = out.pop() ?? "";
    out.push(`${last.slice(0, max - 1).trimEnd()}…`);
  }
  return out;
}

/** Police figée du tampon (T2.2, point ouvert en T1.1) : police standard PDF, rendue à l'identique partout. */
export const STAMP_FONT = "Helvetica";
const SVG_FONT_FAMILY = "Helvetica, Arial, sans-serif";
/** Largeur utile du cadre ; au-delà, la ligne est resserrée. */
export const STAMP_TEXT_WIDTH = 330;
export const STAMP_SIZE = Object.freeze({ width: 360, height: 160, radius: 14, stroke: 3, inset: 4 });
/** Bleu encre du tampon. */
export const STAMP_COLOR = "#1f3a8a";

/** Mesure la largeur d'un texte (unités du tampon). Par défaut : estimation prudente, 0,7 × taille par caractère. */
export type StampMeasure = (text: string, size: number, bold: boolean) => number;
const estimate: StampMeasure = (text, size) => text.length * size * 0.7;

export interface StampRow {
  text: string;
  /** Centre horizontal. */
  x: number;
  /** Ligne de base, depuis le haut. */
  y: number;
  size: number;
  bold: boolean;
  /** Largeur imposée si le texte déborde, sinon null. */
  fitWidth: number | null;
}

export interface StampLayout {
  width: number;
  height: number;
  rows: StampRow[];
}

const groupSiret = (s: string) => `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6, 9)} ${s.slice(9)}`;
const clean = (v: string) => v.replace(/[\u0000-\u001f\u007f]/g, " "); // eslint-disable-line no-control-regex

/** Mise en page unique du tampon, rendue en SVG (écran) et dans le PDF du devis (T2.2). */
export function stampLayout(identity: StampIdentity, measure: StampMeasure = estimate): StampLayout {
  const row = (text: string, y: number, size: number, bold: boolean): StampRow => ({
    text,
    x: 180,
    y,
    size,
    bold,
    fitWidth: measure(text, size, bold) > STAMP_TEXT_WIDTH ? STAMP_TEXT_WIDTH : null,
  });
  const name = wrap(clean(identity.legalName), NAME_LINE, 2);
  const address = [identity.addressLine1, identity.addressLine2, `${identity.postalCode} ${identity.city}`]
    .filter((l): l is string => !!l && l.trim() !== "")
    .map((l) => wrap(clean(l), ADDRESS_LINE, 1)[0]!);
  const rows: StampRow[] = [];
  let y = 36;
  for (const l of name) {
    rows.push(row(l, y, 18, true));
    y += 22;
  }
  y += 2;
  for (const l of address) {
    rows.push(row(l, y, 13, false));
    y += 17;
  }
  if (identity.siret) rows.push(row(`SIRET ${groupSiret(identity.siret)}`, Math.min(y + 4, 150), 13, false));
  return { width: STAMP_SIZE.width, height: STAMP_SIZE.height, rows };
}

/** Tampon d'entreprise (SVG 360 × 160), généré à la volée depuis l'identité confirmée. Tout texte est échappé. */
export function stampSvg(identity: StampIdentity): string {
  const l = stampLayout(identity);
  const rows = l.rows.map(
    (r) =>
      `<text x="${r.x}" y="${r.y}" text-anchor="middle" font-size="${r.size}"${r.bold ? ' font-weight="700"' : ""}${r.fitWidth ? ` textLength="${r.fitWidth}" lengthAdjust="spacingAndGlyphs"` : ""}>${xml(r.text)}</text>`,
  );
  const { inset, radius, stroke } = STAMP_SIZE;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${l.width}" height="${l.height}" viewBox="0 0 ${l.width} ${l.height}" font-family="${SVG_FONT_FAMILY}" fill="${STAMP_COLOR}">` +
    `<rect x="${inset}" y="${inset}" width="${l.width - 2 * inset}" height="${l.height - 2 * inset}" rx="${radius}" fill="none" stroke="${STAMP_COLOR}" stroke-width="${stroke}"/>` +
    rows.join("") +
    `</svg>`
  );
}
