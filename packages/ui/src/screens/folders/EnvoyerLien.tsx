import { depotEmailRequestSchema, linkMarkCount, type DepotEmailDraft, type FolderDto } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import type { QuoteEmailForm } from "../quotes/EnvoyerDevis.js";
import { FOLDER_TEXT, folderErrorText } from "./folders-text.js";

const areaClass = "min-h-48 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const codeOf = (e: unknown) => (e instanceof ApiError ? e.code : "");

/**
 * « Envoyer le lien au client » (T3.3 étape 2, ADR-042, niveau 2) : destinataire, objet, texte exacts, liste des pièces
 * demandées. « [lien du dossier] » est remplacé par le lien à l'envoi. « Envoyer » prépare puis valide aussitôt ;
 * l'email part 5 s plus tard (bandeau [Annuler]). Raison sociale ou SIRET manquant : lien « Compléter mon entreprise ».
 */
export function EnvoyerLien(props: { api: ApiClient; folder: FolderDto; initial: QuoteEmailForm | null; onScheduled: (actionId: string, form: QuoteEmailForm) => void; onCompleteCompany: () => void; onBack: () => void }) {
  const [draft, setDraft] = useState<DepotEmailDraft | null>(null);
  const [f, setF] = useState<QuoteEmailForm | null>(props.initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; identity: boolean } | null>(null);

  useEffect(() => {
    let alive = true;
    props.api.depotEmailDraft(props.folder.id).then(
      (d) => {
        if (!alive) return;
        setDraft(d);
        setF((cur) => cur ?? { to: d.to, subject: d.subject, text: d.text, saveEmailOnClient: true });
      },
      (e: unknown) => alive && setError({ text: folderErrorText(codeOf(e)) ?? errorMessage(e), identity: false }),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.folder.id]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!f || !draft) return;
    const to = f.to.trim();
    const form = { ...f, to };
    if (linkMarkCount(form.text) !== 1) return setError({ text: folderErrorText("LIEN_MANQUANT")!, identity: false });
    const checked = depotEmailRequestSchema.safeParse({ to, subject: form.subject, text: form.text, saveEmailOnClient: form.saveEmailOnClient && to !== draft.to });
    if (!checked.success) {
      const field = checked.error.issues[0]?.path[0];
      return setError({ text: field === "to" ? "Indiquez une adresse email valide." : "L'objet et le message ne peuvent pas être vides.", identity: false });
    }
    setBusy(true);
    setError(null);
    let actionId: string | null = null;
    try {
      const prepared = await props.api.prepareDepotEmail(props.folder.id, checked.data);
      actionId = prepared.actionId;
      await props.api.approveAction(prepared.actionId, prepared.payloadSha256);
      props.onScheduled(prepared.actionId, form);
    } catch (err) {
      if (actionId) {
        const late = await props.api.cancelAction(actionId).then(
          () => false,
          (x: unknown) => x instanceof ApiError && x.code === "TROP_TARD",
        );
        if (late) {
          setError({ text: "Trop tard, c'est déjà parti.", identity: false });
          setBusy(false);
          return;
        }
        await props.api.rejectAction(actionId).catch(() => undefined);
      }
      const code = codeOf(err);
      setError({
        text: code === "ENVOI_INDISPONIBLE" ? "Impossible d'envoyer pour l'instant. Réessayez dans un moment." : (folderErrorText(code) ?? errorMessage(err)),
        identity: code === "IDENTITE_MANQUANTE",
      });
      setBusy(false);
    }
  }

  const changedAddress = Boolean(f && draft && f.to.trim() !== draft.to && EMAIL_RE.test(f.to.trim()));
  return (
    <StepScreen step={null} title={FOLDER_TEXT.sendTitle}>
      {error && <Message tone="warning">{error.text}</Message>}
      {error?.identity && (
        <Button variant="secondary" onClick={props.onCompleteCompany}>
          {FOLDER_TEXT.completeCompany}
        </Button>
      )}
      {f && draft && (
        <form id="envoyer-lien" onSubmit={send} className="flex flex-col gap-4">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
            <Label className="flex flex-col gap-2">
              {FOLDER_TEXT.sendTo} {draft.toName ? `(${draft.toName})` : ""}
              <Input type="email" value={f.to} maxLength={254} placeholder="adresse@exemple.fr" onChange={(e) => { setError(null); setF({ ...f, to: e.target.value }); }} />
            </Label>
            {changedAddress && <CheckboxOption label={FOLDER_TEXT.saveOnClient} checked={f.saveEmailOnClient} onCheckedChange={(v) => setF({ ...f, saveEmailOnClient: v === true })} />}
            <Label className="flex flex-col gap-2">
              {FOLDER_TEXT.subject}
              <Input value={f.subject} maxLength={200} onChange={(e) => setF({ ...f, subject: e.target.value })} />
            </Label>
            <Label className="flex flex-col gap-2">
              {FOLDER_TEXT.message}
              <textarea className={areaClass} value={f.text} maxLength={20_000} onChange={(e) => setF({ ...f, text: e.target.value })} />
            </Label>
            <p className="text-base text-text-muted">{FOLDER_TEXT.linkMarkHelp}</p>
          </fieldset>
          <section className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] p-4 text-base" aria-label={FOLDER_TEXT.piecesAsked}>
            <p className="text-text-muted">{FOLDER_TEXT.piecesAsked}</p>
            <ul className="list-disc pl-6 text-text-primary">
              {draft.pieces.map((p) => (
                <li key={p.id}>{p.label}</li>
              ))}
            </ul>
          </section>
        </form>
      )}
      <BottomActions>
        {f && draft && (
          <Button type="submit" form="envoyer-lien" disabled={busy}>
            {FOLDER_TEXT.send}
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack} disabled={busy}>
          {FOLDER_TEXT.backToFolder}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
