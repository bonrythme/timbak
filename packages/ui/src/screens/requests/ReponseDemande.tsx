import { slotText, type RequestReplyProposal } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { REQUEST_TEXT, requestErrorText } from "./requests-text.js";

const errCode = (e: unknown) => (typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "");
const shownSlot = (p: RequestReplyProposal) => (p.slot ? slotText({ date: p.slot.date, debut: p.slot.debut, fin: p.slot.fin, ...(p.slot.jours ? { jours: p.slot.jours } : {}) }) : null);

/**
 * Réponse au client (T4.1 étape 2, PR 2b, ADR-045) : texte proposé par Timbak (créneau calculé, ou la question à
 * poser), retouchable ici, puis mis « À valider » (niveau 2). Après la mise à valider, le texte ne change plus.
 */
export function ReponseDemande(props: { api: ApiClient; id: string; initial?: RequestReplyProposal | null; notice?: string | null; onCreated: (actionId: string) => void; onBack: () => void }) {
  const [p, setP] = useState<RequestReplyProposal | null>(props.initial ?? null);
  const [subject, setSubject] = useState(props.initial?.subject ?? "");
  const [text, setText] = useState(props.initial?.text ?? "");
  const [notice, setNotice] = useState<string | null>(props.notice ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function take(x: RequestReplyProposal) {
    setP(x);
    setSubject(x.subject);
    setText(x.text);
  }

  useEffect(() => {
    if (props.initial) return;
    let alive = true;
    props.api.requestReply(props.id).then(
      (x) => alive && take(x),
      (e: unknown) => alive && setError(requestErrorText(errCode(e)) ?? errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.id, props.initial]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!p) return;
    if (!subject.trim() || !text.trim()) return setError("L'objet et le texte ne peuvent pas être vides.");
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await props.api.createRequestReply(props.id, { subject, text, slotStartsAt: p.slot?.startsAt ?? null });
      props.onCreated(r.actionId);
    } catch (err) {
      const code = errCode(err);
      if (code === "CRENEAU_PRIS") {
        // Le créneau a changé depuis l'ouverture : nouvelle proposition, à relire.
        const x = await props.api.requestReply(props.id).catch(() => null);
        if (x) {
          take(x);
          const s = shownSlot(x);
          setNotice(s ? REQUEST_TEXT.slotTakenNext(s) : REQUEST_TEXT.slotTaken);
        } else setError(REQUEST_TEXT.slotTaken);
      } else setError(requestErrorText(code) ?? errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const slot = p ? shownSlot(p) : null;
  return (
    <StepScreen step={null} title={REQUEST_TEXT.replyTitle}>
      {notice && <Message tone="info">{notice}</Message>}
      {error && <Message tone="warning">{error}</Message>}
      {!p && !error && <p className="text-base text-text-muted">Chargement…</p>}
      {p && (
        <form id="reponse" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
          <p className="break-all text-base text-text-body">
            {REQUEST_TEXT.replyTo} : {p.toName ? `${p.toName} — ` : ""}
            {p.to}
          </p>
          {slot && (
            <p className="text-base text-text-body">
              {REQUEST_TEXT.replySlot} : <span className="amount">{slot}</span>
            </p>
          )}
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
            <Label className="flex flex-col gap-2">
              {REQUEST_TEXT.replySubject}
              <Input maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} />
            </Label>
            <label className="flex flex-col gap-2 text-base text-text-body">
              {REQUEST_TEXT.replyText}
              <textarea
                rows={10}
                maxLength={20_000}
                value={text}
                onChange={(e) => setText(e.target.value)}
                className="w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary"
              />
            </label>
          </fieldset>
          <p className="text-base text-text-muted">{REQUEST_TEXT.replyHint}</p>
        </form>
      )}
      <BottomActions>
        {p && (
          <Button type="submit" form="reponse" disabled={busy}>
            {REQUEST_TEXT.replySubmit}
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack}>
          {REQUEST_TEXT.back}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
