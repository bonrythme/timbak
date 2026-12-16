/*
 * Numéro de téléphone sous une seule forme (« +33612345678 ») pour reconnaître un client existant (T4.1 étape 2).
 * Numéros à 10 chiffres commençant par 0 : préfixes d'outre-mer reconnus, sinon métropole.
 */
const OVERSEAS: ReadonlyArray<readonly [string, string]> = [
  ["0262", "262"], ["0263", "262"], ["0692", "262"], ["0693", "262"], ["0269", "262"], ["0639", "262"],
  ["0590", "590"], ["0690", "590"], ["0691", "590"],
  ["0596", "596"], ["0696", "596"], ["0697", "596"],
  ["0594", "594"], ["0694", "594"],
];

export function normalizePhone(raw: string): string | null {
  let s = raw.trim().replace(/\(0\)/g, "").replace(/[\s.\-()/]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  if (s.startsWith("+")) return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
  if (!/^0[1-9]\d{8}$/.test(s)) return null;
  const overseas = OVERSEAS.find(([p]) => s.startsWith(p));
  return overseas ? `+${overseas[1]}${s.slice(1)}` : `+33${s.slice(1)}`;
}
