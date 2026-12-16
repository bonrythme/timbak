import { z } from "zod";
import { emailSchema, loginCodeSchema } from "./codes.js";
import { TRADE_PACKS } from "../onboarding/trade-pack.js";
import { DEFAULT_TIME_ZONE } from "../dates/local-date.js";

// Requêtes ---------------------------------------------------------------

/** Texte saisi par une personne : sans caractères de contrôle (retours à la ligne, octet nul…). */
const humanText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "caractère interdit");

export const signupRequestSchema = z.object({
  organizationName: humanText(120),
  displayName: humanText(60),
  email: emailSchema,
});

export const loginRequestSchema = z.object({ email: emailSchema });

export const loginVerifySchema = z.object({ email: emailSchema, code: loginCodeSchema });

/** Le code est normalisé côté serveur (`normalizePairingCode`) : ici on borne seulement la saisie. */
export const pairRequestSchema = z.object({ code: z.string().min(1).max(20) });

export const createFieldUserSchema = z.object({ displayName: humanText(60) });

// Réponses (les clés inconnues sont retirées par Zod) ----------------------

export const roleSchema = z.enum(["ADMIN", "FIELD"]);

export const sessionResponseSchema = z.object({ token: z.string(), expiresAt: z.iso.datetime() });

/** Métier choisi (T1.1) : donne le libellé des missions (Chantier, Intervention…), pour les deux rôles (T3.1). */
const tradePackOut = z.enum(TRADE_PACKS).nullable().default(null);
/** Fuseau horaire de l'entreprise (T4.3 1c, ADR-049) : les écrans y affichent les heures, salarié compris. */
const timeZoneOut = z.string().min(1).default(DEFAULT_TIME_ZONE);

/** GET /me pour le dirigeant. */
export const meAdminSchema = z.object({
  role: z.literal("ADMIN"),
  user: z.object({ id: z.uuid(), displayName: z.string(), email: z.string() }),
  organization: z.object({ id: z.uuid(), name: z.string(), tradePack: tradePackOut, timeZone: timeZoneOut }),
  /** Heure du serveur (T3.2) : l'appareil en déduit l'écart de son horloge. */
  serverTime: z.string(),
});

/** GET /me pour le salarié : jamais d'email, d'identifiant d'entreprise ni de donnée du dirigeant. */
export const meFieldSchema = z.object({
  role: z.literal("FIELD"),
  user: z.object({ id: z.uuid(), displayName: z.string() }),
  organization: z.object({ name: z.string(), tradePack: tradePackOut, timeZone: timeZoneOut }),
  serverTime: z.string(),
});

export const teamMemberSchema = z.object({
  id: z.uuid(),
  displayName: z.string(),
  role: roleSchema,
  status: z.enum(["ACTIVE", "DISABLED"]),
  hasActiveSession: z.boolean(),
});

export const pairingCodeResponseSchema = z.object({ userId: z.uuid(), code: z.string(), expiresAt: z.iso.datetime() });

export const errorResponseSchema = z.object({ error: z.string() });

export type SignupRequest = z.infer<typeof signupRequestSchema>;
export type LoginVerifyRequest = z.infer<typeof loginVerifySchema>;
export type SessionResponse = z.infer<typeof sessionResponseSchema>;
export type MeAdmin = z.infer<typeof meAdminSchema>;
export type MeField = z.infer<typeof meFieldSchema>;
export type Me = MeAdmin | MeField;
export type TeamMember = z.infer<typeof teamMemberSchema>;
export type PairingCodeResponse = z.infer<typeof pairingCodeResponseSchema>;
export type Role = z.infer<typeof roleSchema>;
