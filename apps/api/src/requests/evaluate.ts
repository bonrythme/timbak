import {
  busyBetween,
  getCatalogItem,
  getPlanningRules,
  getRequest,
  getWorkTime,
  listCalendarSources,
  clientsMatchingContact,
  orgTerritory,
  planningMissions,
  proposedReplySlots,
  saveLight,
  type CatalogRow,
  type ClientRequestRow,
  type Tx,
} from "@timbak/db";
import {
  addDays,
  dayBounds,
  freeSlots,
  lightDetailSchema,
  localDate,
  localMinutes,
  minutesOf,
  missionBusy,
  normalizePhone,
  parseDictatedQty,
  requestLight,
  requestReadingSchema,
  safeQuestion,
  searchDuration,
  sellable,
  slotStillFree,
  staleAgenda,
  storedRequestFormSchema,
  type LightDetail,
  type LightResult,
  type LocalSlot,
  type ResolvedLine,
  type Slot,
  type Territory,
} from "@timbak/shared";

/*
 * Couleur d'une demande (T4.1 étape 2, ADR-045, conception § 7.5). Tout est calculé ici, par le code : lignes reliées
 * au catalogue, stock vendable, créneaux libres (étape 1). Recalculée à la réception, après la lecture, à l'ouverture
 * de la fiche, et avant de préparer un devis ou une réponse : un créneau passé ou pris n'est jamais proposé.
 */

/** Recherche bornée aux 120 jours d'agenda copiés (ADR-044). */
const SEARCH_AHEAD_DAYS = 120;
/** Fenêtre parcourue pour le premier créneau après un délai : jusqu'au bout des 120 jours copiés. */
const AFTER_SPAN_DAYS = SEARCH_AHEAD_DAYS;
const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
const weekdayOf = (date: string) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
};

const hhmm = (at: Date, territory: Territory) => {
  const m = localMinutes(at, territory);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
export const toLocalSlot = (s: Slot, territory: Territory): LocalSlot => ({ date: localDate(s.start, territory), debut: hhmm(s.start, territory), fin: hhmm(s.end, territory) });

async function catalogLine(tx: Tx, cache: Map<string, CatalogRow | null>, id: string | null): Promise<CatalogRow | null> {
  if (!id) return null;
  if (!cache.has(id)) cache.set(id, await getCatalogItem(tx, id));
  const row = cache.get(id) ?? null;
  return row && !row.archived ? row : null;
}

function resolved(row: CatalogRow | null, label: string, qty: string | null): ResolvedLine {
  return {
    itemId: row?.id ?? null,
    label: row?.label ?? label,
    qtyMilli: qty === null ? null : parseDictatedQty(qty),
    unit: row?.unit ?? "FORFAIT",
    kind: row?.kind ?? "PRESTATION",
    sellableMilli: row?.level ? sellable(row.level) : null,
    restockDays: row?.restockDays ?? null,
    durationMinutes: row?.durationMinutes ?? null,
  };
}

/** Lignes et clarté de la demande : lecture de l'assistant si elle existe, sinon le formulaire seul (sans texte libre). */
async function linesOf(tx: Tx, r: ClientRequestRow): Promise<{ lines: ResolvedLine[]; clear: boolean; question: string | null } | null> {
  const cache = new Map<string, CatalogRow | null>();
  if (r.readingState === "LUE" && r.reading) {
    const reading = requestReadingSchema.safeParse(r.reading);
    if (!reading.success) return null;
    const lines: ResolvedLine[] = [];
    // Les articles cochés sur le lien restent la référence (quantité comprise) : la lecture n'ajoute que ce qui est
    // écrit à côté et n'a pas été coché.
    const form = r.form ? storedRequestFormSchema.safeParse(r.form) : null;
    const checked = new Set<string>();
    if (form?.success) {
      for (const it of form.data.items) {
        const row = await catalogLine(tx, cache, it.itemId);
        lines.push(resolved(row?.onRequestLink ? row : null, row?.label ?? "Article", it.qty));
        checked.add(it.itemId);
      }
    }
    for (const l of reading.data.lines) {
      if (l.itemId && checked.has(l.itemId)) continue;
      lines.push(resolved(await catalogLine(tx, cache, l.itemId), l.label, l.qty));
    }
    return { lines, clear: reading.data.clear, question: reading.data.clear ? null : safeQuestion(reading.data.question) };
  }
  if (r.source === "LIEN" && r.form && r.wanted.trim() === "") {
    const form = storedRequestFormSchema.safeParse(r.form);
    if (!form.success) return null;
    const lines: ResolvedLine[] = [];
    for (const it of form.data.items) {
      const row = await catalogLine(tx, cache, it.itemId);
      // Un article qui n'est plus proposé sur le lien n'est plus relié.
      lines.push(resolved(row?.onRequestLink ? row : null, row?.label ?? "Article", it.qty));
    }
    return { lines, clear: true, question: null };
  }
  return null;
}

/** Client existant reconnu par email ou téléphone exacts ; rien n'est créé. */
async function recognizeClient(tx: Tx, r: ClientRequestRow): Promise<string | null> {
  const email = r.contact.email?.trim().toLowerCase() || null;
  const phone = r.contact.phone ? normalizePhone(r.contact.phone) : null;
  if (!email && !phone) return null;
  const digits = phone?.replace(/\D/g, "") ?? "";
  const clients = await clientsMatchingContact(tx, { email, phoneTail: digits.length >= 9 ? digits.slice(-9) : null });
  const hit = clients.find((c) => (email && c.email?.trim().toLowerCase() === email) || (phone && c.phone && normalizePhone(c.phone) === phone));
  return hit?.id ?? null;
}

/** Minutes travaillées dans une journée, pause réglée retirée. */
function workedMinutes(hours: { start: string; end: string }, rules: { breakStart: string | null; breakEnd: string | null }): number {
  const open = minutesOf(hours.start);
  const close = minutesOf(hours.end);
  const pause = rules.breakStart && rules.breakEnd ? Math.max(0, Math.min(close, minutesOf(rules.breakEnd)) - Math.max(open, minutesOf(rules.breakStart))) : 0;
  return close - open - pause;
}

export interface Evaluation {
  result: LightResult;
  detail: LightDetail;
}

/** Calcule et enregistre la couleur d'une demande ; `null` tant qu'il n'y a rien à colorer (demande à lire). */
export async function evaluateRequest(tx: Tx, requestId: string, now: Date): Promise<Evaluation | null> {
  const r = await getRequest(tx, requestId);
  if (!r) return null;
  const basis = await linesOf(tx, r);
  if (!basis) return null;
  const territory = await orgTerritory(tx);
  const today = localDate(now, territory);
  const rules = await getPlanningRules(tx);
  const work = await getWorkTime(tx);
  const workTimeKnown = work.workDays.length > 0 && work.workHours !== null;
  const span = searchDuration(basis.lines, rules);
  // Même définition que freeSlots : pause de midi déduite (relecture Fable), sinon 3 jours devenaient 4.
  const dayLength = work.workHours ? Math.max(15, workedMinutes(work.workHours, rules)) : rules.defaultDurationMinutes;
  // Plus long qu'une journée de travail : compté en journées entières (10 h pour une journée de 9 h → 2 journées).
  const days = "days" in span ? span.days : span.minutes > dayLength ? Math.min(60, Math.ceil(span.minutes / dayLength)) : 0;
  // Plusieurs journées : autant de journées travaillées entièrement libres, d'affilée (jours non travaillés sautés).
  const durationMinutes = days > 0 || !("minutes" in span) ? dayLength : span.minutes;
  const horizon = addDays(today, SEARCH_AHEAD_DAYS);

  const find = async (fromDay: string, toDay: string): Promise<Slot | null> => {
    const from = fromDay < today ? today : fromDay;
    const to = toDay > horizon ? horizon : toDay;
    if (!workTimeKnown || from > to) return null;
    // Un travail de plusieurs jours qui commence dans la période peut finir après : on lit un peu plus loin.
    const until = days > 1 ? (addDays(to, 2 * days + 7) > horizon ? horizon : addDays(to, 2 * days + 7)) : to;
    const missions = await planningMissions(tx, addDays(from, -1), addDays(until, 1));
    const agenda = await busyBetween(tx, dayBounds(from, territory).start, dayBounds(until, territory).end);
    const proposed = await proposedReplySlots(tx, { after: now, exceptRequestId: r.id });
    const busy = [...missions.flatMap((m) => missionBusy(m, rules, territory)), ...agenda.map((b) => ({ start: b.start, end: b.end, kind: "AGENDA" as const })), ...proposed.map((b) => ({ ...b, kind: "MISSION" as const }))];
    const slots = freeSlots({ workDays: work.workDays, workHours: work.workHours, rules, busy, from: dayBounds(from, territory).start, to: dayBounds(until, territory).end, durationMinutes, now, territory, max: days > 1 ? 400 : 1 });
    if (days <= 1) return slots[0] ?? null;
    const freeDay = new Map(slots.map((s) => [localDate(s.start, territory), s] as const));
    for (const [date, first] of freeDay) {
      if (date > to) break;
      let last = first;
      let d = date;
      let n = 1;
      while (n < days) {
        d = addDays(d, 1);
        if (d > until) break;
        if (!work.workDays.includes(weekdayOf(d))) continue;
        const next = freeDay.get(d);
        if (!next) break;
        last = next;
        n++;
      }
      if (n === days) return { start: first.start, end: last.end };
    }
    return null;
  };

  const slotInWindow = await find(r.wishedFrom, r.wishedTo);
  // Les points de départ possibles (après la période, après chaque délai) sont lus d'avance : la fonction reste pure.
  const after = new Map<string, Slot | null>();
  const delays = [addDays(r.wishedTo, 1), ...basis.lines.filter((l) => l.restockDays !== null).map((l) => addDays(today, l.restockDays ?? 0))];
  for (const d of new Set(delays)) after.set(d, await find(d, addDays(d, AFTER_SPAN_DAYS)));
  const result = requestLight({
    lines: basis.lines,
    clear: basis.clear,
    workTimeKnown,
    today,
    windowTo: r.wishedTo,
    slotInWindow,
    slotFrom: (date) => (after.has(date) ? (after.get(date) ?? null) : null),
  });
  const slot = "slot" in result && result.slot ? { ...toLocalSlot(result.slot, territory), ...(days > 1 ? { jours: days } : {}) } : null;
  const stale = slot ? staleAgenda(await listCalendarSources(tx), now) : null;
  const detail = lightDetailSchema.parse({
    reason: result.light === "VERT" ? null : result.reason,
    lines: basis.lines.map((l) => ({ itemId: l.itemId, label: l.label, qtyMilli: l.qtyMilli, unit: l.itemId ? l.unit : null })),
    missing: result.light === "ORANGE" ? result.missing : [],
    restockKnown: result.light === "ORANGE" ? result.restockKnown : true,
    slot,
    staleAgenda: stale,
    question: result.light === "ROUGE" ? (basis.question ?? null) : null,
  });
  await saveLight(tx, r.id, result.light, detail, r.clientId ?? (await recognizeClient(tx, r)));
  return { result, detail };
}

/**
 * Le créneau d'une réponse au client est-il encore libre (revérifié à [Valider], T4.1 PR 2b) ? Même lecture que la
 * recherche (missions ouvertes, agenda copié, créneaux proposés à d'autres clients, règles, heures de travail du
 * moment) ; ne propose rien d'autre.
 */
export async function replySlotStillFree(tx: Tx, slot: { startsAt: string; endsAt: string }, now: Date, requestId: string): Promise<boolean> {
  const start = new Date(slot.startsAt);
  const end = new Date(slot.endsAt);
  if (!(start.getTime() < end.getTime())) return false;
  const territory = await orgTerritory(tx);
  const rules = await getPlanningRules(tx);
  const work = await getWorkTime(tx);
  const from = localDate(start, territory);
  const to = localDate(end, territory);
  const missions = await planningMissions(tx, addDays(from, -1), addDays(to, 1));
  const agenda = await busyBetween(tx, dayBounds(from, territory).start, dayBounds(to, territory).end);
  // Créneaux déjà proposés à d'autres clients : occupés (relecture Fable) ; ceux de cette demande ne comptent pas.
  const proposed = await proposedReplySlots(tx, { after: now, exceptRequestId: requestId });
  const busy = [...missions.flatMap((m) => missionBusy(m, rules, territory)), ...agenda.map((b) => ({ start: b.start, end: b.end, kind: "AGENDA" as const })), ...proposed.map((b) => ({ ...b, kind: "MISSION" as const }))];
  return slotStillFree({ start, end, workDays: work.workDays, workHours: work.workHours, rules, busy, now, territory });
}
