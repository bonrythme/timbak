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

/**
 * Adresse du lien actif, ou null s'il n'est plus valable : réglage absent, expiré, secret changé (autre version ou
 * empreinte différente). Ne lève jamais : sert à l'écran des actions et à l'exécuteur.
 */
export function validLinkUrl(cfg: DepotLinkConfig | null | undefined, link: { id: string; tokenSha256: string; keyVersion: number; expiresAt: Date } | null | undefined, now: Date): string | null {
  if (!cfg || !link || link.expiresAt.getTime() <= now.getTime() || link.keyVersion !== cfg.keyVersion) return null;
  const token = linkToken(cfg.secret, link.id);
  return tokenHash(token) === link.tokenSha256 ? linkUrl(cfg.publicUrl, token) : null;
}
