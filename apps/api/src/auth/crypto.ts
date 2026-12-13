import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { PAIRING_ALPHABET, PAIRING_CODE_LENGTH } from "@timbak/shared";

/** Code de connexion du dirigeant : 6 chiffres tirés uniformément. */
export function generateLoginCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** Code d'accès salarié : 8 caractères tirés uniformément dans l'alphabet sans ambiguïté. */
export function generatePairingCode(): string {
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) code += PAIRING_ALPHABET[randomInt(0, PAIRING_ALPHABET.length)];
  return code;
}

/** Jeton de session : 32 octets aléatoires en base64url (43 caractères). */
export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Empreinte stockée d'un code (connexion ou accès) : HMAC-SHA256 avec le secret du serveur. */
export function hmacCode(secret: string, value: string): Buffer {
  return createHmac("sha256", secret).update(value).digest();
}

/** Empreinte stockée d'un jeton de session. */
export function sha256Token(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}
