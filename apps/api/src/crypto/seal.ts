import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/*
 * Secrets chiffrés en base : jetons de la plateforme de factures électroniques (T2.4 étape 3a, ADR-032) et adresses
 * privées des agendas (T4.1, ADR-044), chacun avec sa propre clé. AES-256-GCM,
 * nonce aléatoire de 12 octets, identifiant de l'entreprise en données associées (un jeton recopié dans une autre
 * entreprise ne s'ouvre pas). Format : nonce (12) | étiquette (16) | texte chiffré. Rien n'est journalisé ici.
 */
const NONCE = 12;
const TAG = 16;

function checkKey(key: Buffer): void {
  if (key.length !== 32) throw new Error("Clé de chiffrement des jetons : 32 octets attendus.");
}

export function sealToken(plain: string, key: Buffer, orgId: string): Buffer {
  checkKey(key);
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(orgId, "utf8"));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

export function openToken(sealed: Buffer | Uint8Array, key: Buffer, orgId: string): string | null {
  checkKey(key);
  const buf = Buffer.from(sealed);
  if (buf.length <= NONCE + TAG) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(0, NONCE));
    decipher.setAAD(Buffer.from(orgId, "utf8"));
    decipher.setAuthTag(buf.subarray(NONCE, NONCE + TAG));
    return Buffer.concat([decipher.update(buf.subarray(NONCE + TAG)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
