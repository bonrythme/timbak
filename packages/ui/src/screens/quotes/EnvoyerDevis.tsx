import { formatCents, quoteEmailRequestSchema, type QuoteDetailDto, type QuoteEmailDraft } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";

/** Ce que le dirigeant a écrit : gardé par l'application pour revenir à l'identique après [Annuler]. */
export interface QuoteEmailForm {
  to: string;
  subject: string;
  text: string;
  saveEmailOnClient: boolean;
}

const areaClass = "min-h-48 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * « Envoyer le devis » (T2.2 étape 2, ADR-027) : destinataire, objet et texte exacts, nom de la pièce jointe et
 * montant affichés. « Envoyer » prépare l'envoi puis le valide aussitôt ; il part 5 s plus tard (bandeau [Annuler]).
 */
export function EnvoyerDevis(props: {
  api: ApiClient;
  quote: QuoteDetailDto;
  initial: QuoteEmailForm | null;
  onScheduled: (actionId: string, form: QuoteEmailForm) => void;
  onBack: () => void;
}) {
  const [draft, setDraft] = useState<QuoteEmailDraft | null>(null);
  const [f, setF] = useState<QuoteEmailForm | null>(props.initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    props.api.quoteEmailDraft(props.quote.id).then(
      (d) => {
        if (!alive) return;
        setDraft(d);
        setF((cur) => cur ?? { to: d.to, subject: d.subject, text: d.text, saveEmailOnClient: true });
      },
      (e: unknown) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.quote.id]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!f || !draft) return;
    const to = f.to.trim();
    const form = { ...f, to };
    // Mêmes règles que le serveur (schéma partagé) : un refus a toujours un message qui dit quoi corriger.
    const req = { to, subject: form.subject, text: form.text, saveEmailOnClient: form.saveEmailOnClient && to !== draft.to };
    const checked = quoteEmailRequestSchema.safeParse(req);
    if (!checked.success) {
      const field = checked.error.issues[0]?.path[0];
      return setError(
        field === "to"
          ? "Indiquez une adresse email valide pour le client."
          : field === "subject"
            ? "L'objet doit tenir sur une ligne (200 caractères au plus), sans tabulation."
            : "L'objet et le message ne peuvent pas être vides.",
      );
    }
    setBusy(true);
    setError(null);
    let actionId: string | null = null;
    try {
      const prepared = await props.api.prepareQuoteEmail(props.quote.id, checked.data);
      actionId = prepared.actionId;
      await props.api.approveAction(prepared.actionId, prepared.payloadSha256);
      props.onScheduled(prepared.actionId, form);
    } catch (err) {
      if (actionId) {
        // Préparé mais validation sans réponse : la validation a pu passer quand même. On la reprend (annulation)
        // puis on écarte l'action ; si c'est trop tard, l'envoi est parti et on le dit.
        const late = await props.api.cancelAction(actionId).then(
          () => false,
          (e: unknown) => e instanceof ApiError && e.code === "TROP_TARD",
        );
        if (late) {
          setError("Trop tard, c'est déjà parti.");
          setBusy(false);
          return;
        }
        await props.api.rejectAction(actionId).catch(() => undefined);
      }
      setError(err instanceof ApiError && err.code === "ENVOI_INDISPONIBLE" ? "Impossible d'envoyer pour l'instant. Réessayez dans un moment." : errorMessage(err));
      setBusy(false);
    }
  }

  const changedAddress = Boolean(f && draft && f.to.trim() !== draft.to && EMAIL_RE.test(f.to.trim()));
  return (
    <StepScreen step={null} title={`Envoyer le devis ${props.quote.number ?? ""}`}>
      {error && <Message tone="warning">{error}</Message>}
      {f && draft && (
        <form id="envoyer-devis" onSubmit={send} className="flex flex-col gap-4">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
            <Label className="flex flex-col gap-2">
              Pour {draft.toName ? `(${draft.toName})` : ""}
              <Input type="email" value={f.to} maxLength={254} placeholder="adresse@exemple.fr" onChange={(e) => { setError(null); setF({ ...f, to: e.target.value }); }} />
            </Label>
            {changedAddress && (
              <CheckboxOption label="Enregistrer cette adresse sur la fiche du client" checked={f.saveEmailOnClient} onCheckedChange={(v) => setF({ ...f, saveEmailOnClient: v === true })} />
            )}
            <Label className="flex flex-col gap-2">
              Objet
              <Input value={f.subject} maxLength={200} onChange={(e) => setF({ ...f, subject: e.target.value })} />
            </Label>
            <Label className="flex flex-col gap-2">
              Message
              <textarea className={areaClass} value={f.text} maxLength={20_000} onChange={(e) => setF({ ...f, text: e.target.value })} />
            </Label>
          </fieldset>
          <dl className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] p-4 text-base">
            <div className="flex justify-between gap-3">
              <dt className="text-text-muted">Pièce jointe</dt>
              <dd className="break-all text-text-primary">{draft.attachmentName}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-muted">Montant</dt>
              <dd className="amount text-text-primary">{formatCents(draft.totalTtcCents)} TTC</dd>
            </div>
          </dl>
        </form>
      )}
      <BottomActions>
        {f && draft && (
          <Button type="submit" form="envoyer-devis" disabled={busy}>
            Envoyer
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack} disabled={busy}>
          Retour au devis
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
