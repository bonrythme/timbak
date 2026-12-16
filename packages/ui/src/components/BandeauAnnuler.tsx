import { useEffect, useState } from "react";

export interface Scheduled {
  id: string;
  /** Heure locale (ms) de fin du délai d'annulation, à partir de la réponse du serveur. */
  deadline: number;
  /** Texte du bandeau (« Envoi programmé » par défaut). */
  label?: string;
}

/**
 * Bandeau [Annuler] (CLAUDE.md §7, charte : « Action programmée • [Annuler (5s)] »), fixé en bas d'écran,
 * un par envoi en attente. Pour un envoi, le délai réel est tenu par le serveur ; pour une saisie de stock (T2.1),
 * c'est l'écran qui attend la fin du délai avant d'enregistrer.
 */
export function BandeauAnnuler(props: { scheduled: Scheduled[]; message: { text: string; tone: "ok" | "info" } | null; onCancel: (id: string) => void; onElapsed: (id: string) => void; /** Barre latérale affichée (T4.4) : centré sur la zone de contenu. */ offsetLeft?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (props.scheduled.length === 0) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [props.scheduled.length]);
  useEffect(() => {
    for (const s of props.scheduled) if (s.deadline <= now) props.onElapsed(s.id);
  }, [now, props.scheduled]);

  if (props.scheduled.length === 0 && !props.message) return null;
  return (
    <div className={`fixed right-0 bottom-0 ${props.offsetLeft ? "left-[var(--sidebar-width)]" : "left-0"} pointer-events-none z-50 flex flex-col items-center gap-2 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]`}>
      {props.scheduled.map((s) => {
        // Lu à chaque rendu (toutes les 200 ms) : jamais plus de 5, jamais moins de 1.
        const seconds = Math.min(5, Math.max(1, Math.ceil((s.deadline - Date.now()) / 1000)));
        return (
          <div
            key={s.id}
            role="status"
            className="pointer-events-auto flex w-full max-w-md items-center justify-between gap-4 rounded-[16px] border border-status-pending/40 bg-chrome-surface px-4 py-2 shadow-lg"
          >
            <p className="text-base text-text-primary">{s.label ?? "Envoi programmé"}</p>
            <button
              type="button"
              onClick={() => props.onCancel(s.id)}
              className="min-h-12 min-w-12 shrink-0 whitespace-nowrap rounded-full border border-[var(--border-strong)] px-5 text-base font-semibold text-text-primary tabular-nums hover:bg-chrome-hover"
            >
              Annuler ({seconds} s)
            </button>
          </div>
        );
      })}
      {props.message && (
        <p
          role="status"
          className={`pointer-events-auto w-full max-w-md rounded-[16px] bg-chrome-surface px-4 py-3 text-base shadow-lg ${props.message.tone === "ok" ? "text-status-success" : "text-text-primary"}`}
        >
          {props.message.text}
        </p>
      )}
    </div>
  );
}
