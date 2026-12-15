/** Chiffrement des jetons de la plateforme (ADR-032) : module commun déplacé dans `crypto/seal.ts` (T4.1). */
export { openToken, sealToken } from "../crypto/seal.js";
