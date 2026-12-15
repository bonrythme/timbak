const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029/\\:*?"<>|]/g;
const NAME_MAX = 120;

/**
 * Nom d'un fichier dans le ZIP du dossier : « 01 - Photo chaudière avant.jpg ». Aucun chemin, aucun « .. », aucun
 * caractère interdit sous Windows ; coupé par caractère (jamais une moitié d'emoji) ; doublons « (2) », « (3) »…
 */
export function zipEntryName(index: number, label: string, ext: string, taken: Set<string>): string {
  const clean = label.replace(FORBIDDEN, " ").replace(/\.{2,}/g, " ").replace(/\s+/g, " ").replace(/^[\s.]+|[\s.]+$/g, "") || "Pièce";
  const prefix = `${String(index).padStart(2, "0")} - `;
  const chars = [...`${prefix}${clean}`].slice(0, NAME_MAX);
  const stem = chars.join("").trimEnd();
  let name = `${stem}.${ext}`;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} (${n}).${ext}`;
  taken.add(name.toLowerCase());
  return name;
}
