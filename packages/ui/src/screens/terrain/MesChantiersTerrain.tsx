import { sortFieldMissions, type FieldMissionDTO } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { frDate } from "../quotes/quote-label.js";
import { deviceDay } from "./terrain-label.js";

/**
 * Accueil du salarié (T3.1, § 4.1) : ses missions ouvertes, aujourd'hui d'abord (date du téléphone). S'il n'en a
 * qu'une, elle s'ouvre directement (au premier chargement seulement).
 */
export function MesChantiersTerrain(props: { api: ApiClient; userName: string; list: string; none: string; autoOpen: boolean; onOpen: (id: string, only: boolean) => void; onLogout: () => void }) {
  const [rows, setRows] = useState<FieldMissionDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    props.api
      .fieldMissions()
      .then((r) => {
        if (!alive) return;
        const sorted = sortFieldMissions(r, deviceDay(new Date().toISOString()));
        if (sorted.length === 1 && props.autoOpen) return props.onOpen(sorted[0]!.id, true);
        setRows(sorted);
      })
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [props.api]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-5 bg-chrome-bg p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-between">
        <p className="text-base font-semibold tracking-wide text-text-body">TIMBAK</p>
        <p className="text-base text-text-body">{props.userName}</p>
      </div>
      <h1 className="text-3xl font-semibold text-text-primary">{props.list}</h1>
      {error && <p role="alert" className="text-base text-text-primary">{error}</p>}
      {rows !== null && rows.length === 0 && <p className="text-base text-text-body">{props.none}</p>}
      <ul className="flex flex-col gap-3" aria-label={props.list}>
        {(rows ?? []).map((m) => (
          <li key={m.id}>
            <button type="button" onClick={() => props.onOpen(m.id, false)} className="flex min-h-16 w-full flex-col gap-1 rounded-[20px] bg-chrome-surface px-5 py-4 text-left">
              <span className="text-lg font-semibold text-text-primary">{m.title}</span>
              {m.place && <span className="text-base text-text-body">{m.place.split("\n")[0]}</span>}
              <span className="text-base text-text-body">{m.scheduledOn ? `Prévu le ${frDate(m.scheduledOn)}` : "Sans date"}</span>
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
