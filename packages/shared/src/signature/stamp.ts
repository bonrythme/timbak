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

/** Largeur utile du cadre ; au-delà, la ligne est resserrée (estimation prudente : 0,7 × taille par caractère). */
const FIT = 330;
function fit(text: string, fontSize: number): string {
  return text.length * fontSize * 0.7 > FIT ? ` textLength="${FIT}" lengthAdjust="spacingAndGlyphs"` : "";
}

const groupSiret = (s: string) => `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6, 9)} ${s.slice(9)}`;

/** Tampon d'entreprise (SVG 360 × 160), généré à la volée depuis l'identité confirmée. Tout texte est échappé. */
export function stampSvg(identity: StampIdentity): string {
  const name = wrap(identity.legalName, NAME_LINE, 2);
  const address = [identity.addressLine1, identity.addressLine2, `${identity.postalCode} ${identity.city}`]
    .filter((l): l is string => !!l && l.trim() !== "")
    .map((l) => wrap(l, ADDRESS_LINE, 1)[0]!);
  const rows: string[] = [];
  let y = 36;
  for (const l of name) {
    rows.push(`<text x="180" y="${y}" text-anchor="middle" font-size="18" font-weight="700"${fit(l, 18)}>${xml(l)}</text>`);
    y += 22;
  }
  y += 2;
  for (const l of address) {
    rows.push(`<text x="180" y="${y}" text-anchor="middle" font-size="13"${fit(l, 13)}>${xml(l)}</text>`);
    y += 17;
  }
  if (identity.siret) rows.push(`<text x="180" y="${Math.min(y + 4, 150)}" text-anchor="middle" font-size="13">${xml(`SIRET ${groupSiret(identity.siret)}`)}</text>`);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="160" viewBox="0 0 360 160" font-family="Inter, Arial, sans-serif" fill="#1f3a8a">` +
    `<rect x="4" y="4" width="352" height="152" rx="14" fill="none" stroke="#1f3a8a" stroke-width="3"/>` +
    rows.join("") +
    `</svg>`
  );
}
