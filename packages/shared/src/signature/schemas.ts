import { z } from "zod";
import { SIGNATURE_SOURCES } from "./png.js";

/** Image envoyée par l'application : PNG en base64 (≤ 200 Ko une fois décodé, vérifié par le serveur). */
export const saveSignatureRequestSchema = z
  .object({
    imagePngBase64: z.string().min(1).max(280_000),
    source: z.enum(SIGNATURE_SOURCES),
  })
  .strict();
export type SaveSignatureRequest = z.infer<typeof saveSignatureRequestSchema>;

/** Ce que l'écran sait de la signature : jamais l'image elle-même. */
export const signatureInfoSchema = z.object({ source: z.enum(SIGNATURE_SOURCES), createdAt: z.string() });
export type SignatureInfo = z.infer<typeof signatureInfoSchema>;
