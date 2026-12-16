import { fieldMissionFromCache, sortFieldMissions, type FieldMissionDTO } from "@timbak/shared";
import { terrainWhen } from "../planning/planning-text.js";
import { useEffect, useState } from "react";
import { Mark } from "../../components/brand.js";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { FIELD_MISSIONS_KEY, offlineBanner, readThrough, useOfflineTick, useRefreshWhenOnline, type OfflineSession } from "../../offline/session.js";
import { pendingLabel } from "./terrain-label.js";
import { orgDay } from "./terrain-label.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

/**
 * Accueil du salarié (T3.1, § 4.1) : ses missions ouvertes, aujourd'hui d'abord (date du téléphone). S'il n'en a
 * qu'une, elle s'ouvre directement (au premier chargement seulement).
 */
export function MesChantiersTerrain(props: { api: ApiClient; offline: OfflineSession | null; userName: string; list: string; none: string; autoOpen: boolean; onOpen: (id: string, only: boolean) => void; onLogout: () => void }) {
  const tz = useOrgTimeZone();
  const [rows, setRows] = useState<FieldMissionDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [since, setSince] = useState<number | null>(null);
  const refresh = useRefreshWhenOnline(since !== null);
  const [pending, setPending] = useState(0);
  const tick = useOfflineTick(props.offline);

  useEffect(() => {
    let alive = true;
    void props.offline?.store.outbox.countPending().then((n) => alive && setPending(n));
    return () => {
      alive = false;
    };
  }, [tick, props.offline]);

  useEffect(() => {
    let alive = true;
    // T3.2 : sans réseau, la liste gardée sur le téléphone (déjà filtrée pour le salarié).
    readThrough(props.offline, FIELD_MISSIONS_KEY, () => props.api.fieldMissions())
      .then(({ value: r, fetchedAt, fromCache }) => {
        if (!alive) return;
        setSince(fromCache ? fetchedAt : null);
        // T4.1 : une liste gardée avant la mise à jour n'a pas encore l'heure ni la durée.
        const sorted = sortFieldMissions(r.map((x) => fieldMissionFromCache(x) ?? x), orgDay(new Date().toISOString(), tz));
        if (sorted.length === 1 && props.autoOpen && refresh === 0) return props.onOpen(sorted[0]!.id, true);
        setRows(sorted);
      })
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [props.api, refresh]);

  return (
    <main className="terrain-theme mx-auto flex min-h-screen w-full max-w-md flex-col gap-5 bg-chrome-bg p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-2 text-base font-semibold tracking-wide text-text-body">
          <Mark size={20} decorative />
          TIMBAK
        </p>
        <p className="text-base text-text-body">{props.userName}</p>
      </div>
      <h1 className="text-3xl font-semibold text-text-primary">{props.list}</h1>
      {since !== null && <p role="status" className="text-base text-text-primary">{offlineBanner(since, tz)}</p>}
      {pendingLabel(pending) && (
        <p role="status" className="flex items-center gap-2 text-base text-text-primary tabular-nums">
          <span aria-hidden className="inline-block size-3 rounded-full bg-status-pending" />
          {pendingLabel(pending)}
        </p>
      )}
      {error && <p role="alert" className="text-base text-text-primary">{error}</p>}
      {rows !== null && rows.length === 0 && <p className="text-base text-text-body">{props.none}</p>}
      <ul className="flex flex-col gap-3" aria-label={props.list}>
        {(rows ?? []).map((m) => (
          <li key={m.id}>
            <button type="button" onClick={() => props.onOpen(m.id, false)} className="flex min-h-16 w-full flex-col gap-1 rounded-[20px] bg-chrome-surface px-5 py-4 text-left">
              <span className="text-lg font-semibold text-text-primary">{m.title}</span>
              {m.place && <span className="text-base text-text-body">{m.place.split("\n")[0]}</span>}
              <span className="text-base text-text-body">{terrainWhen(m, tz) ?? "Sans date"}</span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={props.onLogout} className="mt-auto min-h-12 rounded-full border border-[#E3E3E3] px-6 text-base text-text-primary">
        Me déconnecter
      </button>
    </main>
  );
}
