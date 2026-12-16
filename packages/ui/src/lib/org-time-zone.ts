import { DEFAULT_TIME_ZONE, type Me } from "@timbak/shared";
import { createContext, useContext } from "react";

/**
 * Fuseau horaire de l'entreprise (T4.3 1c, ADR-049) : les écrans y affichent les heures et « aujourd'hui », pour le
 * dirigeant comme pour le salarié, quel que soit le réglage de l'appareil. Fourni par `App` depuis `/me` (en cache hors
 * ligne avec lui) ; Paris tant que le territoire n'est pas confirmé ou qu'une ancienne réponse en cache ne le porte pas.
 */
export function orgTimeZoneOf(me: Pick<Me, "organization"> | null | undefined): string {
  const tz = (me?.organization as { timeZone?: unknown } | undefined)?.timeZone;
  return typeof tz === "string" && tz.length > 0 ? tz : DEFAULT_TIME_ZONE;
}

export const OrgTimeZoneContext = createContext<string>(DEFAULT_TIME_ZONE);
export const useOrgTimeZone = (): string => useContext(OrgTimeZoneContext);
