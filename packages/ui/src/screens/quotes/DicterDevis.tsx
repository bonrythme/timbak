import { useState, type FormEvent } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import type { FromDictation } from "./DevisBrouillon.js";
import { clock, MAX_RECORDING_SECONDS, useRecorder, type Recording } from "./use-recorder.js";

const areaClass = "min-h-24 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary";

/**
 * « Dicter un devis » (T2.2 étape 2, ADR-027) : la voix ou un texte tapé devient un brouillon de devis aux prix du
 * catalogue. Rien ne part et rien n'est numéroté : le brouillon s'ouvre pour être vérifié.
 */
export function DicterDevis(props: { api: ApiClient; initialText?: string; suggestionId?: string; backLabel?: string; onDrafted: (quoteId: string, from: FromDictation) => void; onManual: () => void; onBack: () => void }) {
  // T3.2 étape 2 : ouvert depuis une carte « Préparer un devis », le champ reçoit ce qu'a dit le salarié.
  const [text, setText] = useState(props.initialText ?? "");
  const [recording, setRecording] = useState<Recording | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; manual: boolean } | null>(null);
  const rec = useRecorder((r) => setRecording(r));

  async function toggleMic() {
    setError(null);
    if (rec.state === "recording") setRecording(await rec.stop());
    else {
      setRecording(null);
      await rec.start();
    }
  }

  async function prepare(e: FormEvent) {
    e.preventDefault();
    let audio = recording;
    if (rec.state === "recording") audio = await rec.stop();
    if (!audio && !text.trim()) return setError({ text: "Dites ou écrivez ce que vous voulez facturer.", manual: false });
    setBusy(true);
    setError(null);
    try {
      const r = audio ? await props.api.dictateAudio(audio.blob, audio.seconds, props.suggestionId) : await props.api.dictateText(text.trim(), props.suggestionId);
      props.onDrafted(r.quoteId, { heard: r.heard, unmatchedLines: r.unmatchedLines, clientHeard: r.clientHeard });
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "";
      setError({ text: errorMessage(err), manual: code === "DICTEE_EN_PAUSE" || code === "DICTEE_INDISPONIBLE" });
      setBusy(false);
    }
  }

  const recordingNow = rec.state === "recording";
  return (
    <StepScreen step={null} title="Dicter un devis">
      <p className="text-base text-text-body">Dites ce que vous voulez facturer, à qui et où. Par exemple : « 12 mètres carrés de pose de carrelage chez Mme Payet ».</p>
      {error && <Message tone="warning">{error.text}</Message>}
      {busy && <Message tone="info">Préparation de votre devis…</Message>}
      <form id="dicter-devis" onSubmit={prepare} className="flex flex-col gap-4">
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
          {rec.state === "unsupported" && <p className="text-base text-text-muted">Le micro n'est pas disponible sur cet appareil : écrivez votre demande.</p>}
          {rec.state === "denied" && <Message tone="pending">Le micro est refusé. Autorisez-le dans les réglages de l'appareil, ou écrivez votre demande.</Message>}
          {rec.state !== "unsupported" && (
            <Button type="button" variant="secondary" className="min-h-16" aria-pressed={recordingNow} onClick={() => void toggleMic()}>
              {recordingNow ? `Arrêter · ${clock(rec.seconds)} / ${clock(MAX_RECORDING_SECONDS)}` : recording ? "Recommencer l'enregistrement" : "Appuyer pour parler"}
            </Button>
          )}
          {recording && !recordingNow && (
            <p className="amount text-base text-status-success">
              Enregistrement prêt ({clock(recording.seconds)}).{" "}
              <button type="button" className="min-h-12 underline" onClick={() => setRecording(null)}>
                Effacer
              </button>
            </p>
          )}
          {!recording && !recordingNow && (
            <Label className="flex flex-col gap-2">
              Ou écrivez-le
              <textarea className={areaClass} value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} />
            </Label>
          )}
        </fieldset>
      </form>
      <BottomActions>
        <Button type="submit" form="dicter-devis" disabled={busy}>
          Préparer le brouillon
        </Button>
        {error?.manual && (
          <Button variant="secondary" onClick={props.onManual}>
            Nouveau devis à la main
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack} disabled={busy}>
          {props.backLabel ?? "Retour à mes devis"}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
