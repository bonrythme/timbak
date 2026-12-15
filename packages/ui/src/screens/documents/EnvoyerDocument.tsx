import { documentEmailRequestSchema, type DocumentEmailDraft, type ExternalDocumentDto } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import type { QuoteEmailForm } from "../quotes/EnvoyerDevis.js";
import { DOC_TEXT, signErrorText } from "./documents-text.js";

const areaClass = "min-h-48 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Taille lisible : « 230 Ko », « 1,4 Mo ». */
function sizeLabel(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} Ko` : `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} Mo`;
}

/**
 * « Envoyer le document » (T3.3, ADR-041) : destinataire, objet, texte exacts et nom de la pièce jointe affichés.
 * « Envoyer » prépare l'envoi puis le valide aussitôt ; il part 5 s plus tard (bandeau [Annuler] de l'application).
 */
export function EnvoyerDocument(props: { api: ApiClient; doc: ExternalDocumentDto; initial: QuoteEmailForm | null; onScheduled: (actionId: string, form: QuoteEmailForm) => void; onBack: () => void }) {
  const [draft, setDraft] = useState<DocumentEmailDraft | null>(null);
  const [f, setF] = useState<QuoteEmailForm | null>(props.initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    props.api.documentEmailDraft(props.doc.id).then(
      (d) => {
        if (!alive) return;
        setDraft(d);
        setF((cur) => cur ?? { to: d.to, subject: d.subject, text: d.text, saveEmailOnClient: true });
      },
      (e: unknown) => alive && setError(e instanceof ApiError && e.code === "FICHIER_PURGE" ? signErrorText("FICHIER_PURGE") : errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.doc.id]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!f || !draft) return;
    const to = f.to.trim();
    const form = { ...f, to };
    const req = { seq: draft.seq, expectedSha256: draft.sha256, to, subject: form.subject, text: form.text, saveEmailOnClient: Boolean(props.doc.clientId) && form.saveEmailOnClient && to !== draft.to };
    const checked = documentEmailRequestSchema.safeParse(req);
    if (!checked.success) {
      const field = checked.error.issues[0]?.path[0];
      return setError(
        field === "to" ? "Indiquez une adresse email valide." : field === "subject" ? "L'objet doit tenir sur une ligne (200 caractères au plus), sans tabulation." : "L'objet et le message ne peuvent pas être vides.",
      );
    }
    setBusy(true);
    setError(null);
    let actionId: string | null = null;
    try {
      const prepared = await props.api.prepareDocumentEmail(props.doc.id, checked.data);
      actionId = prepared.actionId;
      await props.api.approveAction(prepared.actionId, prepared.payloadSha256);
      props.onScheduled(prepared.actionId, form);
    } catch (err) {
      if (actionId) {
        // Préparé mais validation sans réponse : on la reprend (annulation) puis on écarte l'action.
        const late = await props.api.cancelAction(actionId).then(
          () => false,
          (x: unknown) => x instanceof ApiError && x.code === "TROP_TARD",
        );
        if (late) {
          setError("Trop tard, c'est déjà parti.");
          setBusy(false);
          return;
        }
        await props.api.rejectAction(actionId).catch(() => undefined);
      }
      const code = err instanceof ApiError ? err.code : "";
      setError(
        code === "ENVOI_INDISPONIBLE"
          ? "Impossible d'envoyer pour l'instant. Réessayez dans un moment."
          : code === "ENVOI_EN_COURS"
            ? "Un envoi de ce document est déjà en cours."
            : code === "DOCUMENT_CHANGE" || code === "FICHIER_PURGE"
              ? signErrorText(code)
              : errorMessage(err),
      );
      setBusy(false);
    }
  }

  const changedAddress = Boolean(props.doc.clientId && f && draft && f.to.trim() !== draft.to && EMAIL_RE.test(f.to.trim()));
  return (
    <StepScreen step={null} title={DOC_TEXT.sendTitle}>
      {error && <Message tone="warning">{error}</Message>}
      {f && draft && (
        <form id="envoyer-document" onSubmit={send} className="flex flex-col gap-4">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
            <Label className="flex flex-col gap-2">
              {DOC_TEXT.sendTo} {draft.toName ? `(${draft.toName})` : ""}
              <Input type="email" value={f.to} maxLength={254} placeholder="adresse@exemple.fr" onChange={(e) => { setError(null); setF({ ...f, to: e.target.value }); }} />
            </Label>
            {changedAddress && <CheckboxOption label={DOC_TEXT.saveOnClient} checked={f.saveEmailOnClient} onCheckedChange={(v) => setF({ ...f, saveEmailOnClient: v === true })} />}
            <Label className="flex flex-col gap-2">
              {DOC_TEXT.subject}
              <Input value={f.subject} maxLength={200} onChange={(e) => setF({ ...f, subject: e.target.value })} />
            </Label>
            <Label className="flex flex-col gap-2">
              {DOC_TEXT.message}
              <textarea className={areaClass} value={f.text} maxLength={20_000} onChange={(e) => setF({ ...f, text: e.target.value })} />
            </Label>
          </fieldset>
          <dl className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] p-4 text-base">
            <div className="flex justify-between gap-3">
              <dt className="whitespace-nowrap text-text-muted">{DOC_TEXT.attachment}</dt>
              <dd className="break-all text-right text-text-primary">
                {draft.attachmentName} <span className="amount whitespace-nowrap text-text-muted">({sizeLabel(draft.byteSize)})</span>
              </dd>
            </div>
          </dl>
        </form>
      )}
      <BottomActions>
        {f && draft && (
          <Button type="submit" form="envoyer-document" disabled={busy}>
            Envoyer
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack} disabled={busy}>
          {DOC_TEXT.backToDocument}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
