import { createHash, createHmac } from "node:crypto";

/*
 * Lien de dépôt d'un dossier (T3.3 étape 2, ADR-042). Le jeton est recalculable (HMAC du secret serveur et de
 * l'identifiant du lien) : le dirigeant peut recopier son lien à tout moment, mais la base ne garde que l'empreinte.
 * Le jeton est placé après le `#` : le navigateur ne l'envoie jamais dans l'adresse (ni journaux, ni proxy, ni Referer).
 */
export interface DepotLinkConfig {
  /** Adresse publique de l'API, sans `/` final (ex. https://api.timbak.fr). */
  publicUrl: string;
  /** Secret serveur, 32 octets au moins. Jamais journalisé. */
  secret: Buffer;
  /** Version du secret : un secret changé rend les anciens liens invalides (« Créez un nouveau lien »). */
  keyVersion: number;
}

export function linkToken(secret: Buffer, linkId: string): string {
  return createHmac("sha256", secret).update(`depot:${linkId}`).digest("base64url");
}

export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function linkUrl(base: string, token: string): string {
  return `${base.replace(/\/+$/, "")}/depot#${token}`;
}

/** Jeton attendu : 32 octets en base64url (43 caractères). Tout le reste est refusé sans requête en base. */
export const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
