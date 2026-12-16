import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/*
 * Lien de demande public (T4.1 étape 2, ADR-045), au niveau de la page de dépôt (ADR-042) : jeton recalculable
 * (HMAC du secret serveur, de l'entreprise et de la version du lien), placé après le `#`, empreinte SHA-256 seule en
 * base. [Nouveau lien] passe à la version suivante : l'ancien jeton ne correspond plus à rien.
 */
export interface RequestLinkConfig {
  /** Adresse publique de l'API, sans `/` final. */
  publicUrl: string;
  /** Secret du lien de demande, 32 octets au moins, distinct de toute autre clé. Jamais journalisé. */
  secret: Buffer;
}

export function requestLinkToken(secret: Buffer, orgId: string, version: number): string {
  return createHmac("sha256", secret).update(`demande:${orgId}:${version}`).digest("base64url");
}

export function requestTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function requestLinkUrl(publicUrl: string, token: string): string {
  return `${publicUrl.replace(/\/+$/, "")}/demande#${token}`;
}

/** Jeton attendu : 32 octets en base64url (43 caractères). Tout le reste est refusé sans requête en base. */
export const REQUEST_TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** Formulaire envoyé trop vite (robot) : écarté sans le dire. */
export const MIN_FILL_MS = 3_000;
/** Page ouverte depuis trop longtemps : le client recharge la page (exigence de Nicolas, 16/12). */
export const ISSUED_TTL_MS = 24 * 3_600_000;

const linkTag = (secret: Buffer, tokenSha256: string) => createHmac("sha256", secret).update(`lien:${tokenSha256}`).digest("base64url").slice(0, 16);
const issuedSig = (secret: Buffer, ms: number, tag: string) => createHmac("sha256", secret).update(`ouvert:${ms}:${tag}`).digest("base64url");

/** Heure d'ouverture du formulaire, signée par le serveur et liée au lien : `<ms>.<lien>.<signature>`. */
export function signIssuedAt(secret: Buffer, tokenSha256: string, at: Date): string {
  const ms = at.getTime();
  const tag = linkTag(secret, tokenSha256);
  return `${ms}.${tag}.${issuedSig(secret, ms, tag)}`;
}

/**
 * - `OK` : signée par le serveur, pour ce lien, entre 3 s et 24 h ;
 * - `FORGEE` : signature fausse ou illisible → réponse 201 silencieuse, rien écrit ;
 * - `TROP_TOT` : moins de 3 s → 201 silencieux ;
 * - `A_RECHARGER` : plus de 24 h, ou signée pour un autre lien (lien renouvelé depuis) → 400 « Rechargez la page ».
 */
export type IssuedCheck = "OK" | "FORGEE" | "TROP_TOT" | "A_RECHARGER";

export function checkIssuedAt(secret: Buffer, tokenSha256: string, issuedAt: string, now: Date): IssuedCheck {
  const m = /^(\d{1,15})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/.exec(issuedAt);
  if (!m) return "FORGEE";
  const ms = Number(m[1]);
  const tag = m[2] as string;
  const expected = Buffer.from(issuedSig(secret, ms, tag));
  const given = Buffer.from(m[3] as string);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return "FORGEE";
  const age = now.getTime() - ms;
  if (tag !== linkTag(secret, tokenSha256)) return "A_RECHARGER";
  if (age < MIN_FILL_MS) return "TROP_TOT";
  if (age > ISSUED_TTL_MS) return "A_RECHARGER";
  return "OK";
}
