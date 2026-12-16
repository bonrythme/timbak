import { FOLDER_LIMITS, PIECE_ACCEPT, type FolderDto, type PieceItem } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { Page } from "../../components/Page.js";
import { frDateIn } from "../quotes/quote-label.js";
import { ACCEPT_LABEL, FOLDER_TEXT, aiLabel, folderErrorText, folderStateLabel, pieceStatusLabel } from "./folders-text.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";
const codeOf = (e: unknown) => (typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "");
const errText = (e: unknown) => folderErrorText(codeOf(e)) ?? errorMessage(e);

/**
 * Fiche d'un dossier administratif (T3.3 étape 2, ADR-042). Bouton principal : [Envoyer le lien au client] tant
 * qu'aucun lien n'est parti ; ensuite aucun (le téléchargement du dossier complet vient avec la PR 2b).
 * États en mots (ambre « À vérifier » / « À refaire », vert « Acceptée »), aucune pastille à chiffre.
 */
export function DossierFiche(props: {
  api: ApiClient;
  id: string;
  refreshKey: number;
  notice?: string | null;
  sendPending: boolean;
  /** Téléphone : pas de téléchargement (comme les autres écrans). */
  canDownload?: boolean;
  onPiece: (folder: FolderDto, pieceId: string) => void;
  onSend: (folder: FolderDto) => void;
  onCompleteCompany: () => void;
  onBack: () => void;
}) {
  const tz = useOrgTimeZone();
  const [f, setF] = useState<FolderDto | null>(null);
  const [error, setError] = useState<{ text: string; identity: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(props.notice ?? null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [confirmNewLink, setConfirmNewLink] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [adding, setAdding] = useState<PieceItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let alive = true;
    props.api.folder(props.id).then(
      (d) => alive && setF(d),
      (e: unknown) => alive && setError({ text: errText(e), identity: false }),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.id, props.refreshKey, again]);

  async function act(run: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    setCopied(null);
    try {
      await run();
      setNotice(done);
      setAgain((n) => n + 1);
    } catch (e) {
      setError({ text: errText(e), identity: codeOf(e) === "IDENTITE_MANQUANTE" });
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!f) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const l = await props.api.folderLink(f.id);
      setCopied(l.url);
      await navigator.clipboard?.writeText(l.url).then(
        () => setNotice(FOLDER_TEXT.copied),
        () => undefined,
      );
      setAgain((n) => n + 1);
    } catch (e) {
      setError({ text: errText(e), identity: codeOf(e) === "IDENTITE_MANQUANTE" });
    } finally {
      setBusy(false);
    }
  }

  /** Archive pour le dossier du client ou le comptable : pièces retenues + récapitulatif. */
  async function downloadZip() {
    if (!f) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const b = await props.api.folderZip(f.id);
      if (!b) return setError({ text: errorMessage(null), identity: false });
      const url = URL.createObjectURL(b);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Dossier - ${f.title}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setNotice(FOLDER_TEXT.zipDone);
    } catch (e) {
      setError({ text: errText(e), identity: false });
    } finally {
      setBusy(false);
    }
  }

  async function addPiece(e: FormEvent) {
    e.preventDefault();
    if (!f || !adding) return;
    if (!adding.label.trim()) return setError({ text: "Donnez un nom à la pièce.", identity: false });
    await act(() => props.api.addFolderPiece(f.id, { ...adding, label: adding.label.trim() }), "Pièce ajoutée au dossier.");
    setAdding(null);
  }

  if (!f)
    return (
      <StepScreen step={null} title={FOLDER_TEXT.listTitle}>
        {error ? <Message tone="warning">{error.text}</Message> : <p className="text-base text-text-body">{FOLDER_TEXT.loading}</p>}
        <BottomActions>
          <Button variant="secondary" onClick={props.onBack}>
            {FOLDER_TEXT.back}
          </Button>
        </BottomActions>
      </StepScreen>
    );

  const state = folderStateLabel(f.state);
  const pieces = f.pieces.filter((p) => p.status !== "RETIREE");
  const expired = f.link !== null && Date.parse(f.link.expiresAt) <= Date.now();
  const removed = f.pieces.filter((p) => p.status === "RETIREE");
  const canSend = !f.archived && f.firstLinkSharedAt === null && f.state === "A_COMPLETER" && !props.sendPending;
  // Après le premier envoi : pouvoir renvoyer le lien tant que des pièces manquent ou sont à refaire.
  const canResend = !f.archived && f.firstLinkSharedAt !== null && !props.sendPending && pieces.some((p) => p.status === "A_DEPOSER" || p.status === "A_REFAIRE");
  // Un lien encore valable serait coupé : demander d'abord.
  const linkLive = f.link !== null && !expired;
  return (
    <Page
      title={f.title}
      primary={
        canSend ? (
          <Button onClick={() => props.onSend(f)} disabled={busy}>
            {FOLDER_TEXT.sendLink}
          </Button>
        ) : undefined
      }
      aside={
        <>
          <p className="text-base text-text-body">
            {f.clientName} · <span className={TONE_CLASS[state.tone]}>{state.text}</span> · ouvert le {frDateIn(f.openedAt, tz)}
          </p>
          {!f.archived && (
            <section className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] p-4 text-base" aria-label="Lien de dépôt">
              {f.link === null ? (
                <p className="text-text-body">{FOLDER_TEXT.noLink}</p>
              ) : expired ? (
                <p className="text-status-pending">{folderErrorText("LIEN_EXPIRE")}</p>
              ) : (
                <p className="text-text-body">
                  {FOLDER_TEXT.linkUntil} {frDateIn(f.link.expiresAt, tz)}
                  {f.firstLinkSharedAt ? ` · ${FOLDER_TEXT.firstShared.toLowerCase()} ${frDateIn(f.firstLinkSharedAt, tz)}` : ""}
                </p>
              )}
              {!f.clientHasEmail && f.firstLinkSharedAt === null && <p className="text-text-muted">{FOLDER_TEXT.noEmail}</p>}
              {copied && <Input readOnly value={copied} aria-label="Lien de votre client" onFocus={(e) => e.currentTarget.select()} />}
              {linkLive && !confirmRevoke && (
                <Button variant="link" className="w-auto self-start px-0" disabled={busy} onClick={() => setConfirmRevoke(true)}>
                  {FOLDER_TEXT.revokeLink}
                </Button>
              )}
            </section>
          )}

          {confirmRevoke && (
            <div className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] p-4">
              <p className="text-base text-text-primary">{FOLDER_TEXT.revokeConfirm}</p>
              <Button variant="secondary" disabled={busy} onClick={() => void act(() => props.api.revokeFolderLink(f.id), FOLDER_TEXT.linkRevoked).then(() => { setConfirmRevoke(false); setCopied(null); })}>
                {FOLDER_TEXT.revokeYes}
              </Button>
              <Button variant="link" onClick={() => setConfirmRevoke(false)}>
                {FOLDER_TEXT.back}
              </Button>
            </div>
          )}

        </>
      }
      actions={
        <>
          {canResend && (
            <Button variant="secondary" onClick={() => props.onSend(f)} disabled={busy}>
              {FOLDER_TEXT.resendLink}
            </Button>
          )}
          {!f.archived && f.link !== null && !expired && (
            <Button variant="secondary" onClick={() => void copy()} disabled={busy}>
              {FOLDER_TEXT.copyLink}
            </Button>
          )}
          {!f.archived && !confirmNewLink && (
            <Button variant="secondary" onClick={() => (linkLive ? setConfirmNewLink(true) : void act(() => props.api.newFolderLink(f.id), FOLDER_TEXT.newLinkDone))} disabled={busy}>
              {FOLDER_TEXT.newLink}
            </Button>
          )}
          {!f.archived && !adding && pieces.length < FOLDER_LIMITS.piecesMax && (
            <Button variant="secondary" onClick={() => setAdding({ label: "", instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] })} disabled={busy}>
              {FOLDER_TEXT.addFolderPiece}
            </Button>
          )}
          {props.canDownload !== false && f.pieces.some((p) => p.status !== "RETIREE" && p.files.some((x) => !x.erased && !x.setAside)) && (
            <Button variant="secondary" onClick={() => void downloadZip()} disabled={busy}>
              {FOLDER_TEXT.downloadZip}
            </Button>
          )}
          {!f.archived && !confirmArchive && (
            <Button variant="secondary" onClick={() => setConfirmArchive(true)} disabled={busy}>
              {FOLDER_TEXT.archive}
            </Button>
          )}
          <Button variant="secondary" onClick={props.onBack}>
            {FOLDER_TEXT.back}
          </Button>
        </>
      }
      notice={
        confirmNewLink || confirmArchive ? (
          <>
            {confirmNewLink && (
              <div className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] p-4">
                <p className="text-base text-text-primary">{FOLDER_TEXT.newLinkConfirm}</p>
                <Button variant="secondary" disabled={busy} onClick={() => void act(() => props.api.newFolderLink(f.id), FOLDER_TEXT.newLinkDone).then(() => setConfirmNewLink(false))}>
                  {FOLDER_TEXT.newLinkYes}
                </Button>
                <Button variant="link" onClick={() => setConfirmNewLink(false)}>
                  {FOLDER_TEXT.back}
                </Button>
              </div>
            )}
            {confirmArchive && (
              <div className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] p-4">
                <p className="text-base text-text-primary">{FOLDER_TEXT.archiveConfirm}</p>
                <Button variant="secondary" disabled={busy} onClick={() => void act(() => props.api.archiveFolder(f.id), FOLDER_TEXT.archived).then(() => setConfirmArchive(false))}>
                  {FOLDER_TEXT.archiveYes}
                </Button>
                <Button variant="link" onClick={() => setConfirmArchive(false)}>
                  {FOLDER_TEXT.back}
                </Button>
              </div>
            )}
          </>
        ) : null
      }
    >
      {error && <Message tone="warning">{error.text}</Message>}
      {error?.identity && (
        <Button variant="secondary" onClick={props.onCompleteCompany}>
          {FOLDER_TEXT.completeCompany}
        </Button>
      )}
      {notice && <Message tone="info">{notice}</Message>}
      {f.archived && <Message tone="info">{FOLDER_TEXT.archivedNotice}</Message>}
      {f.quoteCancelled && !f.archived && <Message tone="pending">{FOLDER_TEXT.quoteCancelled}</Message>}
      {f.state === "COMPLET" && <Message tone="info">{FOLDER_TEXT.complete}</Message>}

      <h2 className="text-xl font-semibold text-text-primary">{FOLDER_TEXT.pieces}</h2>
      <ul className="flex flex-col gap-2" aria-label={FOLDER_TEXT.pieces}>
        {pieces.map((p) => {
          const s = pieceStatusLabel(p.status);
          const live = p.files.filter((x) => !x.setAside && !x.erased);
          const last = live[live.length - 1];
          const ai = last && p.status === "RECUE" ? aiLabel(last) : null;
          return (
            <li key={p.id}>
              <button type="button" onClick={() => props.onPiece(f, p.id)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                <span className="text-base font-semibold text-text-primary">{p.label}</span>
                <span className="text-base text-text-body">
                  <span className={TONE_CLASS[s.tone]}>{s.text}</span>
                  {live.length > 0 ? ` · ${live.length} ${live.length > 1 ? "fichiers" : "fichier"}` : ""}
                  {ai ? (
                    <>
                      {" · "}
                      <span className={TONE_CLASS[ai.tone]}>{ai.text}</span>
                    </>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {removed.length > 0 && (
        <>
          <h2 className="text-xl font-semibold text-text-primary">{FOLDER_TEXT.removedPieces}</h2>
          <ul className="flex flex-col gap-2" aria-label={FOLDER_TEXT.removedPieces}>
            {removed.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => props.onPiece(f, p.id)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                  <span className="text-base text-text-body">{p.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {adding && (
        <form id="ajout-piece" onSubmit={addPiece} className="flex flex-col gap-3 rounded-[16px] border border-[var(--border-card)] p-4">
          <Label className="flex flex-col gap-2">
            {FOLDER_TEXT.pieceLabel}
            <Input value={adding.label} maxLength={FOLDER_LIMITS.labelMax} onChange={(e) => setAdding({ ...adding, label: e.target.value })} />
          </Label>
          <Label className="flex flex-col gap-2">
            {FOLDER_TEXT.pieceInstructions}
            <Input value={adding.instructions} maxLength={FOLDER_LIMITS.instructionsMax} onChange={(e) => setAdding({ ...adding, instructions: e.target.value })} />
          </Label>
          <Label className="flex flex-col gap-2">
            {FOLDER_TEXT.accept}
            <select className={selectClass} value={adding.accept} onChange={(e) => setAdding({ ...adding, accept: e.target.value as PieceItem["accept"] })}>
              {PIECE_ACCEPT.map((a) => (
                <option key={a} value={a}>
                  {ACCEPT_LABEL[a]}
                </option>
              ))}
            </select>
          </Label>
          <Button type="submit" variant="secondary" disabled={busy}>
            {FOLDER_TEXT.addFolderPiece}
          </Button>
        </form>
      )}



    </Page>
  );
}
