/** Ordre des missions du salarié : aujourd'hui, à venir (croissant), passées non closes (plus récente d'abord), sans date. */
export function sortFieldMissions<T extends { id: string; scheduledOn: string | null }>(ms: readonly T[], today: string): T[] {
  const rank = (d: string | null) => (d === null ? 3 : d === today ? 0 : d > today ? 1 : 2);
  return [...ms].sort((a, b) => {
    const ra = rank(a.scheduledOn);
    const rb = rank(b.scheduledOn);
    if (ra !== rb) return ra - rb;
    const da = a.scheduledOn ?? "";
    const db = b.scheduledOn ?? "";
    if (da !== db) return ra === 2 ? (da < db ? 1 : -1) : da < db ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
