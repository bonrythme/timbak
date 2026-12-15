export const MAX_MISSION_STEPS = 12;
export const MAX_STEP_LENGTH = 120;
export const MAX_PLACE_LENGTH = 300;
export const MAX_TITLE_LENGTH = 120;

export interface QuoteForMission {
  id: string;
  number: string;
  site: string | null;
  lines: readonly { label: string }[];
}
export interface ClientForMission {
  id: string;
  name: string;
  phone: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
}
export interface MissionDraft {
  title: string;
  clientId: string | null;
  quoteId: string;
  place: string | null;
  contactName: string | null;
  contactPhone: string | null;
  steps: string[];
}

const cut = (s: string, max: number) => [...s].slice(0, max).join("");

function clientAddress(c: ClientForMission): string | null {
  const street = [c.addressLine1, c.addressLine2].map((x) => x?.trim()).filter(Boolean).join(", ");
  const town = [c.postalCode, c.city].map((x) => x?.trim()).filter(Boolean).join(" ");
  const out = [street, town].filter(Boolean).join(", ");
  return out || null;
}

/**
 * Préremplissage d'une mission depuis un devis accepté. Seuls les libellés des lignes passent : le type d'entrée ne
 * porte ni prix ni quantité, et la sortie est reconstruite clé par clé.
 */
export function draftFromQuote(quote: QuoteForMission, client: ClientForMission | null): MissionDraft {
  const steps: string[] = [];
  for (const l of quote.lines) {
    const s = cut(l.label.trim(), MAX_STEP_LENGTH);
    if (s && !steps.includes(s)) steps.push(s);
    if (steps.length === MAX_MISSION_STEPS) break;
  }
  const site = quote.site?.trim() || null;
  const place = site ?? (client ? clientAddress(client) : null);
  // Le titre est montré au salarié : jamais le numéro du devis (règle FieldMissionDTO).
  const title = cut(client?.name.trim() || steps[0] || "Travaux", MAX_TITLE_LENGTH);
  return {
    title,
    clientId: client?.id ?? null,
    quoteId: quote.id,
    place: place === null ? null : cut(place, MAX_PLACE_LENGTH),
    contactName: client ? cut(client.name, 80) : null,
    contactPhone: client?.phone ? cut(client.phone, 20) : null,
    steps,
  };
}
