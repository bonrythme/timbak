import { MAX_VOCAL_MS, correctedIso, type FieldReportDTO } from "@timbak/shared";
import { useEffect, useRef, useState } from "react";
import { BandeauAnnuler } from "../../components/BandeauAnnuler.js";
import { OfflineFull, type OutboxItem } from "../../offline/store.js";
import { useOfflineTick, type OfflineSession } from "../../offline/session.js";
import { clock, useRecorder, type Recording } from "../quotes/use-recorder.js";
import { resizePhoto } from "./resize-photo.js";
import { notSentLabel, oldestPendingOver24h, pendingLabel, STALE_PENDING_TEXT } from "./terrain-label.js";
import { retryStuck } from "../../offline/sync.js";

type Scheduled = { id: string; deadline: number; label: string };

/** Envoi vu depuis la file locale, au format de la liste « Envoyé aujourd'hui ». */
export function localReport(i: OutboxItem, offsetMs: number | null): FieldReportDTO {
  return {
    id: i.id,
    kind: i.kind,
    capturedAt: correctedIso(i.capturedAtLocal, offsetMs),
    durationMs: i.durationMs,
    receivedAt: new Date(i.sentAt ?? Date.now()).toISOString(),
    purged: false,
  };
}

/**
 * Les deux boutons du Mode Terrain : Photo et Vocal, en bas d'écran, ≥ 64 px. T3.2 : chaque prise est d'abord
 * écrite dans la file du téléphone, puis passe par le bandeau [Annuler] de 5 s ; elle part ensuite seule, tout de
 * suite ou au retour du réseau. Quitter l'écran ne perd rien.
 */
export function CaptureButtons(props: { offline: OfflineSession; missionId: string; closedNotice: string; offsetMs: () => number | null; onSent: (r: FieldReportDTO) => void }) {
  const { offline } = props;
  const tick = useOfflineTick(offline);
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const seenSent = useRef<Set<string> | null>(null);
  const latest = useRef(scheduled);
  latest.current = scheduled;

  useEffect(() => {
    let alive = true;
    void offline.store.outbox.list().then((all) => {
      if (!alive) return;
      const mine = all.filter((i) => i.missionId === props.missionId);
      const sent = mine.filter((i) => i.state === "ENVOYE");
      // Au premier passage, les envois déjà connus ne sont pas « nouveaux ».
      if (seenSent.current === null) seenSent.current = new Set(sent.map((i) => i.id));
      for (const i of sent) {
        if (seenSent.current.has(i.id)) continue;
        seenSent.current.add(i.id);
        props.onSent(localReport(i, props.offsetMs()));
      }
      setItems(mine);
    });
    return () => {
      alive = false;
    };
  }, [tick, offline, props.missionId]);

  useEffect(
    () => () => {
      // Quitter l'écran n'annule rien : ce qui attendait la fin des 5 s part (ajustement 1 de Nicolas).
      const left = latest.current;
      if (left.length === 0) return;
      void Promise.all(left.map((s) => offline.store.outbox.update(s.id, { state: "A_ENVOYER" }))).then(() => offline.engine.kick());
    },
    [offline],
  );

  const rec = useRecorder((r) => void addVocal(r), MAX_VOCAL_MS / 1000);

  async function add(kind: OutboxItem["kind"], blob: Blob, durationMs: number | null) {
    setNotice(null);
    const id = crypto.randomUUID();
    try {
      await offline.store.outbox.put({ id, missionId: props.missionId, kind, blob, capturedAtLocal: Date.now(), durationMs, state: "PROGRAMME", attempts: 0, nextTryAt: 0, problem: null, sentAt: null });
    } catch (e) {
      if (e instanceof OfflineFull) return setNotice("Trop d'envois en attente : retrouvez du réseau avant d'en prendre d'autres.");
      return setNotice("Cette prise n'a pas pu être gardée sur le téléphone, reprenez-la.");
    }
    setScheduled((l) => [...l, { id, deadline: Date.now() + 5000, label: kind === "PHOTO" ? "Photo prête" : `Vocal prêt · ${clock(Math.round((durationMs ?? 0) / 1000))}` }]);
    offline.notify();
  }
  function addVocal(r: Recording) {
    return add("VOCAL", r.blob, Math.min(MAX_VOCAL_MS, Math.max(1, r.ms)));
  }

  async function onPhoto(file: File | undefined) {
    if (!file) return;
    try {
      const small = await resizePhoto(file);
      if (!small) return setNotice("Photo trop lourde, reprenez-la.");
      await add("PHOTO", small, null);
    } catch {
      setNotice("Cette photo n'a pas pu être lue, reprenez-la.");
    }
  }

  const pending = items.filter((i) => i.state === "A_ENVOYER" || i.state === "ENVOI").length;
  const notSent = items.filter((i) => i.state === "PAS_ENVOYE");
  const recording = rec.state === "recording";
  const waitingText = pendingLabel(pending);
  const stale = oldestPendingOver24h(items, Date.now());

  return (
    <>
      {waitingText && (
        <p role="status" className="flex items-center gap-2 text-base text-text-primary tabular-nums">
          <span aria-hidden className="inline-block size-3 rounded-full bg-status-pending" />
          {waitingText}
        </p>
      )}
      {stale && (
        <p role="status" className="flex items-center gap-2 text-base text-text-primary">
          <span aria-hidden className="inline-block size-3 shrink-0 rounded-full bg-status-pending" />
          {STALE_PENDING_TEXT}
        </p>
      )}
      {offline.volatile && <p className="text-base text-text-body">Hors-ligne indisponible sur cet appareil : gardez l'application ouverte jusqu'à l'envoi.</p>}
      {notSent.map((i) => (
        <div key={i.id} className="flex flex-wrap items-center justify-between gap-3 text-base text-text-body" role="status">
          <span>
            {i.kind === "PHOTO" ? "Photo" : "Vocal"} · {notSentLabel(i.problem, props.closedNotice)}
          </span>
          {i.problem === "TOUJOURS_PAS_PARTI" && (
            <button
              type="button"
              onClick={() =>
                void retryStuck(offline.store, i.id).then(() => {
                  offline.notify();
                  offline.engine.kick();
                })
              }
              className="min-h-12 rounded-full border border-[#E3E3E3] px-5 font-semibold text-text-primary"
            >
              Réessayer
            </button>
          )}
          <button
            type="button"
            onClick={() => void offline.store.outbox.remove(i.id).then(() => offline.notify())}
            className="min-h-12 rounded-full border border-[#E3E3E3] px-5 font-semibold text-text-primary"
          >
            Supprimer
          </button>
        </div>
      ))}
      {notice && (
        <p role="alert" className="text-base text-text-primary">
          {notice}
        </p>
      )}
      {rec.state === "denied" && <p className="text-base text-text-primary">Le micro est bloqué : autorisez-le dans les réglages du téléphone.</p>}
      <div className="sticky bottom-0 mt-auto grid grid-cols-2 gap-3 bg-chrome-bg pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <input ref={fileInput} type="file" accept="image/*" capture="environment" className="hidden" aria-label="Prendre une photo" onChange={(e) => {
          void onPhoto(e.target.files?.[0]);
          e.target.value = "";
        }} />
        <button
          type="button"
          disabled={recording}
          onClick={() => fileInput.current?.click()}
          className="min-h-16 rounded-[20px] border-2 border-status-success bg-chrome-surface text-xl font-semibold text-text-primary disabled:opacity-60"
        >
          Photo
        </button>
        <button
          type="button"
          disabled={rec.state === "unsupported"}
          onClick={() => void (recording ? rec.stop().then(addVocal) : rec.start())}
          aria-pressed={recording}
          className="min-h-16 rounded-[20px] border-2 border-accent-primary bg-chrome-surface text-xl font-semibold text-text-primary tabular-nums disabled:opacity-60"
        >
          {recording ? `Arrêter · ${clock(rec.seconds)} / ${clock(MAX_VOCAL_MS / 1000)}` : "Vocal"}
        </button>
      </div>
      <BandeauAnnuler
        scheduled={scheduled}
        message={null}
        onCancel={(id) => {
          setScheduled((l) => l.filter((x) => x.id !== id));
          void offline.store.outbox.remove(id).then(() => offline.notify());
        }}
        onElapsed={(id) => {
          if (!latest.current.some((x) => x.id === id)) return;
          setScheduled((l) => l.filter((x) => x.id !== id));
          latest.current = latest.current.filter((x) => x.id !== id);
          void offline.store.outbox.update(id, { state: "A_ENVOYER" }).then(() => {
            offline.notify();
            offline.engine.kick();
          });
        }}
      />
    </>
  );
}
