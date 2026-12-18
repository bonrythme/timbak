import { FEEDBACK_LIMITS, type FeedbackKind } from "@timbak/shared";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ApiError, type ApiClient } from "../api/client.js";
import { feedbackPlatform, isNativeShell } from "./feedback-platform.js";
import { Button } from "./shadcn/button.js";

export const FEEDBACK_TEXT = {
  entry: "Faire un retour",
  title: "Faire un retour",
  souci: "Signaler un souci",
  amelioration: "Proposer une amélioration",
  label: "Votre message",
  placeholderSouci: "Qu'est-ce qui ne marche pas ? Sur quel écran ?",
  placeholderAmelioration: "Qu'est-ce qui vous simplifierait la vie ?",
  send: "Envoyer",
  sending: "Envoi…",
  close: "Fermer",
  done: "Merci, votre retour a bien été envoyé.",
  tooMany: "Vous avez déjà envoyé plusieurs retours. Réessayez plus tard.",
  kindLabel: "Type de retour",
  context: "Votre nom, votre adresse email, l'écran ouvert et votre appareil sont joints au message pour vous répondre.",
  off: "Les retours ne sont pas encore ouverts.",
  failed: "Le retour n'est pas parti. Réessayez dans un instant.",
} as const;

function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429) return FEEDBACK_TEXT.tooMany;
    if (e.status === 503) return FEEDBACK_TEXT.off;
  }
  return FEEDBACK_TEXT.failed;
}

/**
 * Fenêtre « Faire un retour » des pilotes (18/12) : deux choix, un texte, [Envoyer]. Le serveur ajoute le compte et
 * l'entreprise ; l'écran ouvert, la version et l'appareil partent avec le message. Rien n'est gardé sur l'appareil.
 */
export function FeedbackDialog(props: { api: ApiClient; screen: string; appVersion: string; onClose: () => void }) {
  const [kind, setKind] = useState<FeedbackKind>("SOUCI");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const { onClose } = props;
  const busyRef = useRef(false);
  busyRef.current = busy;

  useEffect(() => {
    // Le focus revient là où il était (entrée de la barre, lien de l'accueil) à la fermeture.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    field.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyRef.current) {
        e.preventDefault();
        onClose();
      }
    };
    // Le focus reste dans la fenêtre tant qu'elle est ouverte.
    const keepFocus = (e: FocusEvent) => {
      if (e.target instanceof Node && !dialog.current?.contains(e.target)) (field.current ?? closeBtn.current)?.focus();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("focusin", keepFocus);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", keepFocus);
      opener?.focus();
    };
  }, [onClose]);
  useEffect(() => {
    if (done) closeBtn.current?.focus();
  }, [done]);

  const ready = message.trim().length >= FEEDBACK_LIMITS.minChars && !busy;
  async function send(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const touch = typeof navigator !== "undefined" && navigator.maxTouchPoints > 1;
      await props.api.sendFeedback({
        kind,
        message: message.trim(),
        screen: props.screen,
        appVersion: props.appVersion,
        platform: feedbackPlatform(typeof navigator !== "undefined" ? navigator.userAgent : "", isNativeShell(typeof window !== "undefined" ? window : null), touch),
      });
      setDone(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  // Groupe de choix au clavier : flèches pour passer de l'un à l'autre, un seul arrêt de tabulation.
  const onChoiceKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const next: FeedbackKind = kind === "SOUCI" ? "AMELIORATION" : "SOUCI";
    setKind(next);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-kind="${next}"]`)?.focus();
  };
  const choice = (k: FeedbackKind, label: string) => (
    <button
      type="button"
      role="radio"
      data-kind={k}
      aria-checked={kind === k}
      tabIndex={kind === k ? 0 : -1}
      onClick={() => setKind(k)}
      className={`min-h-12 flex-1 rounded-full border px-4 text-base ${kind === k ? "border-accent-primary bg-chrome-hover text-text-primary" : "border-line-subtle text-text-body hover:bg-chrome-hover"}`}
    >
      {label}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="retour-titre"
        className="flex max-h-[100dvh] w-full max-w-[560px] flex-col gap-4 overflow-y-auto rounded-t-[var(--radius-lg)] border border-line bg-elevated p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-[0_16px_40px_rgba(0,0,0,0.45)] sm:rounded-[var(--radius-lg)]"
      >
        <h2 id="retour-titre" className="text-xl font-semibold text-text-primary">
          {FEEDBACK_TEXT.title}
        </h2>
        {done ? (
          <>
            <p role="status" className="text-base text-text-body">
              {FEEDBACK_TEXT.done}
            </p>
            <div className="flex justify-end">
              <Button ref={closeBtn} variant="secondary" className="sm:w-auto" onClick={onClose}>
                {FEEDBACK_TEXT.close}
              </Button>
            </div>
          </>
        ) : (
          <form onSubmit={(e) => void send(e)} className="flex flex-col gap-4">
            <div role="radiogroup" aria-label={FEEDBACK_TEXT.kindLabel} onKeyDown={onChoiceKey} className="flex flex-col gap-2 sm:flex-row">
              {choice("SOUCI", FEEDBACK_TEXT.souci)}
              {choice("AMELIORATION", FEEDBACK_TEXT.amelioration)}
            </div>
            <label className="flex flex-col gap-2 text-base text-text-body">
              {FEEDBACK_TEXT.label}
              <textarea
                ref={field}
                rows={6}
                maxLength={FEEDBACK_LIMITS.maxChars}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={kind === "SOUCI" ? FEEDBACK_TEXT.placeholderSouci : FEEDBACK_TEXT.placeholderAmelioration}
                className="w-full rounded-[16px] border border-line-subtle bg-chrome-surface p-4 text-base text-text-primary outline-none placeholder:text-text-muted focus:border-accent-primary"
              />
            </label>
            <p className="text-base text-text-muted">{FEEDBACK_TEXT.context}</p>
            {error && (
              <p role="alert" className="text-base text-status-pending">
                {error}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" className="sm:w-auto" onClick={onClose} disabled={busy}>
                {FEEDBACK_TEXT.close}
              </Button>
              <Button type="submit" className="sm:w-auto" disabled={!ready}>
                {busy ? FEEDBACK_TEXT.sending : FEEDBACK_TEXT.send}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
