import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons.js";
import { clampSeek, formatClock, peaks, progressText } from "./voice.js";

const BARS = 48;
const STEP_S = 5;

/** Les ondes se calculent l'une après l'autre (pas de pic de mémoire sur une fiche chargée de vocaux). */
let decodeQueue: Promise<unknown> = Promise.resolve();
/** Un seul vocal joue à la fois : en lancer un met l'autre en pause. */
let playingNow: HTMLAudioElement | null = null;

/**
 * Lecteur d'un vocal (T4.4, ADR-050), fiche mission du dirigeant seulement (jamais en Mode Terrain).
 * Bouton Lecture/Pause 48 × 48, piste de 48 barres (onde calculée une fois sur l'appareil ; si l'appareil ne sait pas
 * lire le fichier : simple barre), clic, flèches (5 s), Début et Fin pour se déplacer, compteur « 0:12 / 0:45 ». Un seul vocal
 * joue à la fois.
 * La durée vient de la remontée (`durationMs`) : celle d'un enregistrement du navigateur est souvent inconnue.
 */
export function VoicePlayer(props: { src: string; label: string; durationMs: number | null }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [wave, setWave] = useState<number[] | null>(null);
  const [mediaDuration, setMediaDuration] = useState<number | null>(null);
  const duration = props.durationMs !== null && props.durationMs > 0 ? props.durationMs / 1000 : (mediaDuration ?? 0);

  // Onde : une seule lecture du fichier ; en cas d'échec, la simple barre reste (aucune erreur affichée).
  // Contexte hors ligne : aucune sortie son ouverte, aucun plafond de contextes, aucun avertissement sans geste.
  // La source est l'adresse locale (blob:) du fichier déjà chargé par la fiche : rien n'est retéléchargé.
  useEffect(() => {
    let alive = true;
    const Ctx = (window as unknown as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
    if (!Ctx) return;
    const job = decodeQueue.then(async () => {
      if (!alive) return;
      try {
        const bytes = await (await fetch(props.src)).arrayBuffer();
        if (!alive) return;
        const decoded = await new Ctx(1, 1, 44_100).decodeAudioData(bytes);
        if (alive) setWave(peaks(decoded.getChannelData(0), BARS));
      } catch {
        // Format que l'appareil ne sait pas décoder : barre simple.
      }
    });
    decodeQueue = job;
    return () => {
      alive = false;
    };
  }, [props.src]);

  useEffect(
    () => () => {
      if (playingNow === audio.current) playingNow = null;
    },
    [],
  );

  function toggle() {
    const a = audio.current;
    if (!a) return;
    if (a.paused) {
      if (playingNow && playingNow !== a) playingNow.pause();
      playingNow = a;
      void a.play().catch(() => setPlaying(false));
    }
    else a.pause();
  }
  function seekTo(t: number) {
    const a = audio.current;
    const next = clampSeek(t, 0, duration);
    if (a) a.currentTime = next;
    setCurrent(next);
  }
  const ratio = duration > 0 ? Math.min(current / duration, 1) : 0;

  return (
    <div className="flex items-center gap-3 rounded-[var(--radius-inner)] border border-line bg-surface p-2">
      <audio
        ref={audio}
        src={props.src}
        preload="metadata"
        className="hidden"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrent(duration);
        }}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setMediaDuration(e.currentTarget.duration)}
      />
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? "Pause" : "Écouter"}
        className="flex size-12 shrink-0 items-center justify-center rounded-full bg-accent text-accent-text hover:bg-accent-strong"
      >
        <Icon name={playing ? "pause" : "lecture"} size={20} />
      </button>
      <div
        role="slider"
        tabIndex={0}
        aria-label={props.label}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(current)}
        aria-valuetext={progressText(current, duration)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowUp") {
            e.preventDefault();
            seekTo(current + STEP_S);
          } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
            e.preventDefault();
            seekTo(current - STEP_S);
          } else if (e.key === "Home") {
            e.preventDefault();
            seekTo(0);
          } else if (e.key === "End") {
            e.preventDefault();
            seekTo(duration);
          } else if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            toggle();
          }
        }}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          seekTo(((e.clientX - r.left) / r.width) * duration);
        }}
        className="flex h-12 min-w-0 flex-1 cursor-pointer items-center rounded-[var(--radius-sm)] focus-visible:outline-2 focus-visible:outline-accent"
      >
        {wave ? (
          <div data-voice="onde" className="flex h-9 w-full items-center gap-[2px]">
            {wave.map((v, i) => (
              <span key={i} className={`flex-1 rounded-full ${(i + 0.5) / BARS <= ratio ? "bg-accent" : "bg-line-hover"}`} style={{ height: `${Math.max(12, Math.round(v * 100))}%` }} />
            ))}
          </div>
        ) : (
          <div data-voice="barre" className="h-1.5 w-full overflow-hidden rounded-full bg-line-hover">
            <div className="h-full bg-accent" style={{ width: `${ratio * 100}%` }} />
          </div>
        )}
      </div>
      <span className="amount shrink-0 text-base text-text-secondary">
        {formatClock(current)} / {formatClock(duration)}
      </span>
    </div>
  );
}
