import { z } from "zod";
import { centimesSchema } from "../money.js";

export const WEEK_DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"] as const;
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "heure attendue au format HH:MM");

/**
 * Mémoire d'entreprise, version 1 (T1.1). Écrite uniquement par le dirigeant depuis l'écran :
 * aucun contenu venu de l'extérieur (email, vocal, PDF) ne peut la modifier.
 */
export const companyMemorySchema = z
  .object({
    offers: z
      .array(z.object({ label: z.string().trim().min(1).max(80), usualPriceCents: centimesSchema.min(0).max(100_000_000).nullable() }).strict())
      .max(5),
    workDays: z.array(z.enum(WEEK_DAYS)).max(7).refine((d) => new Set(d).size === d.length, "jour en double"),
    workHours: z
      .object({ start: time, end: time })
      .strict()
      .refine((h) => h.start < h.end, "l'heure de fin doit suivre l'heure de début")
      .nullable(),
    clientAddress: z.enum(["VOUS", "TU"]).nullable(),
    tone: z.enum(["SOBRE", "CHALEUREUX"]).nullable(),
  })
  .strict();
export type CompanyMemory = z.infer<typeof companyMemorySchema>;

export const EMPTY_COMPANY_MEMORY: CompanyMemory = { offers: [], workDays: [], workHours: null, clientAddress: null, tone: null };
export const COMPANY_MEMORY_VERSION = 1;
