import { MAX_VOCAL_MS, type FieldReportDTO } from "@timbak/shared";
import { useEffect, useRef, useState } from "react";
import { ApiError, type ApiClient } from "../../api/client.js";
import { BandeauAnnuler } from "../../components/BandeauAnnuler.js";
import { clock, useRecorder, type Recording } from "../quotes/use-recorder.js";
import { resizePhoto } from "./resize-photo.js";

type Item = {
  id: string;
  kind: "PHOTO" | "VOCAL";
  blob: Blob;
  capturedAt: string;
  durationMs: number | null;
  state: "programme" | "envoi" | "echec";
  deadline: number;
};

/**
 * Les deux boutons du Mode Terrain (T3.1) : Photo et Vocal, en bas d'écran, ≥ 64 px. Chaque prise passe par le
 * bandeau [Annuler] de 5 s, puis part. Échec réseau : « Pas envoyé — pas de réseau » et « Réessayer » avec le même
 * identifiant (le serveur ne crée jamais de doublon). La vraie file hors-ligne arrive en T3.2.
 */
export function CaptureButtons(props: { api: ApiClient; missionId: string; onSent: (r: FieldReportDTO) => void; onClosed: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  // Copie à jour de la file et de l'accès serveur, lue au départ de l'écran.
  const latest = useRef({ items, api: props.api, missionId: props.missionId });
  latest.current = { items, api: props.api, missionId: props.missionId };
  useEffect(() => {
    // Remis à vrai au montage : en mode strict, React démonte puis remonte une fois.
    alive.current = true;
    return () => {
      alive.current = false;
      // Quitter l'écran n'annule rien : ce qui attendait la fin des 5 s part tout de suite.
      const { items: left, api, missionId } = latest.current;
      for (const it of left.filter((x) => x.state === "programme")) {
        void api.sendReport(missionId, { id: it.id, blob: it.blob, capturedAt: it.capturedAt, durationMs: it.durationMs }).catch(() => undefined);
      }
    };
  }, []);
  const rec = useRecorder((r) => addVocal(r), MAX_VOCAL_MS / 1000);

  function add(kind: Item["kind"], blob: Blob, durationMs: number | null) {
    setNotice(null);
    setItems((l) => [...l, { id: crypto.randomUUID(), kind, blob, capturedAt: new Date().toISOString(), durationMs, state: "programme", deadline: Date.now() + 5000 }]);
  }
  function addVocal(r: Recording) {
    add("VOCAL", r.blob, Math.min(MAX_VOCAL_MS, Math.max(1, r.ms)));
  }

  async function onPhoto(file: File | undefined) {
    if (!file) return;
    try {
      const small = await resizePhoto(file);
      if (!small) return setNotice("Photo trop lourde, reprenez-la.");
      add("PHOTO", small, null);
    } catch {
      setNotice("Cette photo n'a pas pu être lue, reprenez-la.");
    }
  }

  async function send(item: Item) {
    setItems((l) => l.map((x) => (x.id === item.id ? { ...x, state: "envoi" } : x)));
    try {
      const r = await props.api.sendReport(props.missionId, { id: item.id, blob: item.blob, capturedAt: item.capturedAt, durationMs: item.durationMs });
      if (!alive.current) return;
      setItems((l) => l.filter((x) => x.id !== item.id));
      props.onSent(r);
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof ApiError && (e.status === 404 || (e.status === 409 && e.code === "FERMEE"))) return props.onClosed();
      if (e instanceof ApiError && e.status === 429) setNotice("Trop d'envois d'un coup, réessayez dans un moment.");
      else if (e instanceof ApiError && e.status !== 0) setNotice("Ce fichier n'a pas pu être envoyé.");
      setItems((l) => l.map((x) => (x.id === item.id ? { ...x, state: "echec" } : x)));
    }
  }

  const waiting = items.filter((i) => i.state === "programme");
  const recording = rec.state === "recording";

  return (
    <>
      {items
        .filter((i) => i.state !== "programme")
        .map((i) => (
          <div key={i.id} className="flex items-center justify-between gap-3 text-base text-text-body" role="status">
            {i.state === "envoi" ? (
              <span>Envoi… {i.kind === "PHOTO" ? "photo" : "vocal"}</span>
            ) : (
              <>
                <span>Pas envoyé — pas de réseau</span>
                <button type="button" onClick={() => void send(i)} className="min-h-12 rounded-full border border-[#E3E3E3] px-5 font-semibold text-text-primary">
                  Réessayer
                </button>
              </>
            )}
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
        scheduled={waiting.map((i) => ({ id: i.id, deadline: i.deadline, label: i.kind === "PHOTO" ? "Photo prête" : `Vocal prêt · ${clock(Math.round((i.durationMs ?? 0) / 1000))}` }))}
        message={null}
        onCancel={(id) => setItems((l) => l.filter((x) => x.id !== id))}
        onElapsed={(id) => {
          const it = items.find((x) => x.id === id && x.state === "programme");
          if (it) void send(it);
        }}
      />
    </>
  );
}

