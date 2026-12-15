/*
 * Nettoyage des images déposées par le client (T3.3 étape 2, ADR-042). Le téléphone ré-encode déjà la photo par
 * canvas, ce qui retire les métadonnées ; le serveur le refait au cas où (ancien navigateur, fichier choisi tel quel).
 * Fonctions pures : un fichier mal formé est refusé (null), jamais réparé.
 */

/** Segments gardés avant l'image : tables, en-têtes de trame, APP0 (JFIF), APP2 (profil de couleurs), APP14 (Adobe). */
function keepJpegSegment(marker: number): boolean {
  if (marker === 0xfe) return false; // commentaire
  if (marker >= 0xe0 && marker <= 0xef) return marker === 0xe0 || marker === 0xe2 || marker === 0xee;
  return true;
}

/**
 * Retire APP1 (EXIF, position GPS, XMP), APP3 à APP13, APP15 et les commentaires d'un JPEG, coupe ce qui suit la fin
 * de l'image. Les données de l'image ne sont pas touchées. Gère les JPEG progressifs (segments entre les passes).
 */
export function stripJpegMetadata(input: Uint8Array): Buffer | null {
  const b = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const out: Buffer[] = [b.subarray(0, 2)];
  let i = 2;
  let sawScan = false;
  for (;;) {
    // Marqueur de segment (octets de bourrage 0xFF permis).
    if (i >= b.length || b[i] !== 0xff) return null;
    while (i < b.length && b[i] === 0xff) i++;
    if (i >= b.length) return null;
    const marker = b[i]!;
    i++;
    if (marker === 0xd9) {
      if (!sawScan) return null;
      out.push(Buffer.from([0xff, 0xd9]));
      return Buffer.concat(out);
    }
    if (marker === 0x00 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) return null;
    if (i + 2 > b.length) return null;
    const len = b.readUInt16BE(i);
    if (len < 2 || i + len > b.length) return null;
    const segment = b.subarray(i - 2, i + len);
    i += len;
    if (keepJpegSegment(marker)) out.push(Buffer.concat([Buffer.from([0xff, marker]), segment.subarray(2)]));
    if (marker !== 0xda) continue;
    // Données de l'image après SOS : recopiées telles quelles jusqu'au prochain vrai marqueur.
    sawScan = true;
    const start = i;
    for (;;) {
      if (i + 1 >= b.length) return null;
      if (b[i] === 0xff) {
        const next = b[i + 1]!;
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          i += 2;
          continue;
        }
        if (next === 0xff) {
          i++;
          continue;
        }
        break;
      }
      i++;
    }
    out.push(b.subarray(start, i));
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_DROPPED = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);

/** Retire les textes, l'EXIF et la date d'un PNG ; coupe ce qui suit IEND. Structure des blocs vérifiée. */
export function stripPngMetadata(input: Uint8Array): Buffer | null {
  const b = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (b.length < 8 + 12 || !b.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const out: Buffer[] = [PNG_SIGNATURE];
  let i = 8;
  let first = true;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i);
    if (len > b.length - i - 12) return null;
    const type = b.subarray(i + 4, i + 8).toString("latin1");
    if (!/^[A-Za-z]{4}$/.test(type)) return null;
    if (first && type !== "IHDR") return null;
    first = false;
    const chunk = b.subarray(i, i + 12 + len);
    i += 12 + len;
    if (!PNG_DROPPED.has(type)) out.push(chunk);
    if (type === "IEND") return Buffer.concat(out);
  }
  return null;
}
