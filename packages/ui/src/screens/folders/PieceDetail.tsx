import { FOLDER_LIMITS, type FolderDto, type FolderFileDto } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { PdfPage, usePdf } from "../documents/PdfPage.js";
import { importRefusalText } from "../documents/documents-text.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { frDateIn, frTimeIn } from "../quotes/quote-label.js";
import { ACCEPT_LABEL, FOLDER_TEXT, aiLabel, fileSourceLabel, folderErrorText, pieceStatusLabel } from "./folders-text.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

const codeOf = (e: unknown) => (typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "");
const errText = (e: unknown) => folderErrorText(codeOf(e)) ?? errorMessage(e);
/** Refus de la copie à signer : mêmes mots qu'à l'import d'un document (étape 1). */
const IMPORT_CODES = new Set(["PAS_UN_PDF", "PDF_ILLISIBLE", "PDF_PROTEGE", "FORMULAIRE_DYNAMIQUE", "TROP_DE_PAGES", "TROP_GROS", "PLACE_PLEINE"]);
const EXT: Record<FolderFileDto["mime"], string> = { "image/jpeg": "jpg", "image/png": "png", "application/pdf": "pdf" };

/** Nom de fichier propre pour un téléchargement : lettres, chiffres et tirets. */
function fileName(label: string, seq: number, mime: FolderFileDto["mime"]): string {
  const base = label.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "piece";
  return `${base}-${seq}.${EXT[mime]}`;
}

/** Aperçu d'un fichier : image ou première page du PDF, dessinée (jamais ouverte telle quelle). */
function Apercu(props: { api: ApiClient; folderId: string; file: FolderFileDto; label: string }) {
  const [img, setImg] = useState<string | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [failed, setFailed] = useState(false);
  const { doc, error } = usePdf(pdfBytes);

  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    setImg(null);
    setPdfBytes(null);
    setFailed(false);
    if (props.file.erased) return;
    props.api.folderFile(props.folderId, props.file.id).then(
      async (b) => {
        if (!alive) return;
        if (!b) return setFailed(true);
        if (props.file.mime === "application/pdf") setPdfBytes(new Uint8Array(await b.arrayBuffer()));
        else {
          made = URL.createObjectURL(new Blob([b], { type: props.file.mime }));
          setImg(made);
        }
      },
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [props.api, props.folderId, props.file.id, props.file.erased, props.file.mime]);

  if (props.file.erased) return <p className="text-base text-text-muted">{FOLDER_TEXT.erasedFile}</p>;
  if (failed || error) return <p className="text-base text-text-body">{FOLDER_TEXT.previewError}</p>;
  if (img) return <img src={img} alt={props.label} className="max-h-[60vh] w-full rounded-[12px] object-contain" />;
  if (doc) return <PdfPage doc={doc} page={1} label={`${props.label}, page 1`} />;
  return <p className="text-base text-text-body">{FOLDER_TEXT.loading}</p>;
}

/**
 * Une pièce du dossier (T3.3 étape 2) : aperçu, avis de l'assistant (simple avis), [Accepter] principal,
 * [Faire refaire] + explication, versions. « Effacer ce fichier » : dirigeant seul, après confirmation.
 */
export function PieceDetail(props: { api: ApiClient; folder: FolderDto; pieceId: string; onChanged: (notice: string) => void; onSign: (documentId: string) => void; onBack: () => void; canDownload?: boolean }) {
  const tz = useOrgTimeZone();
  const [f, setF] = useState<FolderDto>(props.folder);
  const piece = f.pieces.find((p) => p.id === props.pieceId);
  const files = piece?.files ?? [];
  const [at, setAt] = useState(Math.max(0, files.length - 1));
  const [redo, setRedo] = useState<string | null>(null);
  const [confirmErase, setConfirmErase] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function reload() {
    const fresh = await props.api.folder(f.id);
    setF(fresh);
    return fresh;
  }

  /** Accepter couvre seulement les fichiers vus : un fichier arrivé entre-temps est refusé par le serveur, puis montré. */
  async function accept() {
    const seenSeq = files.reduce((m, x) => Math.max(m, x.seq), 0);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await props.api.decidePiece(f.id, props.pieceId, seenSeq > 0 ? { decision: "ACCEPTER", seenSeq } : { decision: "ACCEPTER" });
      return props.onChanged(FOLDER_TEXT.accepted);
    } catch (e) {
      setError(errText(e));
      try {
        const fresh = await reload();
        const n = fresh.pieces.find((p) => p.id === props.pieceId)?.files.length ?? 0;
        setAt(Math.max(0, n - 1));
      } catch {
        /* l'erreur affichée suffit */
      }
    } finally {
      setBusy(false);
    }
  }

  async function act(run: () => Promise<unknown>, done: string, leave = false) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await run();
      if (leave) return props.onChanged(done);
      await reload();
      setNotice(done);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function download(file: FolderFileDto) {
    if (!piece) return;
    setError(null);
    try {
      const b = await props.api.folderFile(f.id, file.id);
      if (!b) return setError(folderErrorText("FICHIER_EFFACE"));
      const url = URL.createObjectURL(new Blob([b], { type: file.mime }));
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName(piece.label, file.seq, file.mime);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError(errText(e));
    }
  }

  /** Signer une pièce PDF : copie dans « Documents signés », puis l'écran de pose habituel (étape 1). */
  async function sign(file: FolderFileDto) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await props.api.signFolderFile(f.id, file.id);
      props.onSign(r.documentId);
    } catch (e) {
      const code = codeOf(e);
      setError(IMPORT_CODES.has(code) ? importRefusalText(code as Parameters<typeof importRefusalText>[0]) : errText(e));
      setBusy(false);
    }
  }

  function sendRedo(e: FormEvent) {
    e.preventDefault();
    const reason = (redo ?? "").trim();
    if (!reason) return setError("Expliquez en quelques mots ce qu'il faut refaire.");
    void act(() => props.api.decidePiece(f.id, props.pieceId, { decision: "REFAIRE", reason }), FOLDER_TEXT.redone, true);
  }

  if (!piece)
    return (
      <StepScreen step={null} title={FOLDER_TEXT.listTitle}>
        <Message tone="warning">{errorMessage(null)}</Message>
        <BottomActions>
          <Button variant="secondary" onClick={props.onBack}>
            {FOLDER_TEXT.backToFolder}
          </Button>
        </BottomActions>
      </StepScreen>
    );

  const status = pieceStatusLabel(piece.status);
  const file = files[Math.min(at, files.length - 1)];
  // Sa propre version signée n'a pas d'avis automatique.
  const ai = file && !file.erased && file.source !== "SIGNATURE" ? aiLabel(file) : null;
  const canDecide = !f.archived && piece.status === "RECUE";
  // Une pièce acceptée peut encore être refaite (erreur vue après coup) : jamais une impasse.
  const canRedo = !f.archived && (piece.status === "RECUE" || piece.status === "ACCEPTEE");
  const canRemove = !f.archived && piece.status !== "RETIREE";
  return (
    <StepScreen step={null} title={piece.label}>
      <p className="text-base text-text-body">
        <span className={TONE_CLASS[status.tone]}>{status.text}</span> · {ACCEPT_LABEL[piece.accept]}
      </p>
      {piece.instructions && <p className="text-base text-text-body">{piece.instructions}</p>}
      {piece.status === "A_REFAIRE" && piece.redoReason && <p className="text-base text-status-pending">{piece.redoReason}</p>}
      {error && <Message tone="warning">{error}</Message>}
      {notice && <Message tone="info">{notice}</Message>}

      <h2 className="text-xl font-semibold text-text-primary">{FOLDER_TEXT.files}</h2>
      {!file && <p className="text-base text-text-body">{FOLDER_TEXT.noFile}</p>}
      {file && (
        <section className="flex flex-col gap-3" aria-label={`Fichier ${file.seq}`}>
          <p className="text-base text-text-body">
            <span className="amount">Fichier {file.seq}</span> · {fileSourceLabel(file.source)} · {frDateIn(file.receivedAt, tz)} à {frTimeIn(file.receivedAt, tz)}
            {file.setAside ? ` · ${FOLDER_TEXT.setAside}` : ""}
          </p>
          <Apercu api={props.api} folderId={f.id} file={file} label={`${piece.label}, fichier ${file.seq}`} />
          {ai && (
            <div className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] p-4 text-base">
              <p className={TONE_CLASS[ai.tone]}>{ai.text}</p>
              {file.aiMotif && <p className="text-text-body">{file.aiMotif}</p>}
              <p className="text-text-muted">{FOLDER_TEXT.aiNote}</p>
            </div>
          )}
          {files.length > 1 && (
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" disabled={at <= 0} onClick={() => setAt((n) => n - 1)}>
                {FOLDER_TEXT.previous}
              </Button>
              <Button variant="secondary" className="flex-1" disabled={at >= files.length - 1} onClick={() => setAt((n) => n + 1)}>
                {FOLDER_TEXT.next}
              </Button>
            </div>
          )}
          {!file.erased && (
            <div className="flex flex-wrap gap-2">
              {props.canDownload !== false && (
                <Button variant="link" className="w-auto px-2" onClick={() => void download(file)}>
                  {FOLDER_TEXT.download}
                </Button>
              )}
              {file.mime === "application/pdf" && piece.status !== "RETIREE" && !file.setAside && !f.archived && (
                <Button variant="link" className="w-auto px-2" disabled={busy} onClick={() => void sign(file)}>
                  {FOLDER_TEXT.signPiece}
                </Button>
              )}
              {file.canRecheck && !f.archived && (
                <Button variant="link" className="w-auto px-2" disabled={busy} onClick={() => void act(() => props.api.recheckFolderFile(f.id, file.id), FOLDER_TEXT.rechecked)}>
                  {FOLDER_TEXT.recheck}
                </Button>
              )}
              {!confirmErase && (
                <Button variant="link" className="w-auto px-2" disabled={busy} onClick={() => setConfirmErase(true)}>
                  {FOLDER_TEXT.erase}
                </Button>
              )}
            </div>
          )}
          {confirmErase && !file.erased && (
            <div className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] p-4">
              <p className="text-base text-text-primary">{FOLDER_TEXT.eraseConfirm}</p>
              <Button variant="secondary" disabled={busy} onClick={() => void act(() => props.api.eraseFolderFile(f.id, file.id), FOLDER_TEXT.erased).then(() => setConfirmErase(false))}>
                {FOLDER_TEXT.eraseYes}
              </Button>
              <Button variant="link" onClick={() => setConfirmErase(false)}>
                {FOLDER_TEXT.back}
              </Button>
            </div>
          )}
        </section>
      )}

      {redo !== null && (
        <form id="faire-refaire" onSubmit={sendRedo} className="flex flex-col gap-3">
          <Label className="flex flex-col gap-2">
            {FOLDER_TEXT.redoReason}
            <Input value={redo} maxLength={FOLDER_LIMITS.reasonMax} onChange={(e) => setRedo(e.target.value)} />
          </Label>
        </form>
      )}

      {confirmRemove && canRemove && (
        <div className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] p-4">
          <p className="text-base text-text-primary">{FOLDER_TEXT.removeConfirm}</p>
          <Button variant="secondary" disabled={busy} onClick={() => void act(() => props.api.removeFolderPiece(f.id, props.pieceId), FOLDER_TEXT.removed, true)}>
            {FOLDER_TEXT.removeYes}
          </Button>
          <Button variant="link" onClick={() => setConfirmRemove(false)}>
            {FOLDER_TEXT.back}
          </Button>
        </div>
      )}

      <BottomActions>
        {canDecide && redo === null && !confirmRemove && (
          <Button disabled={busy} onClick={() => void accept()}>
            {FOLDER_TEXT.acceptPiece}
          </Button>
        )}
        {canRedo && redo === null && !confirmRemove && (
          <Button variant="secondary" disabled={busy} onClick={() => setRedo("")}>
            {FOLDER_TEXT.redo}
          </Button>
        )}
        {redo !== null && (
          <Button type="submit" form="faire-refaire" disabled={busy}>
            {FOLDER_TEXT.redoSend}
          </Button>
        )}
        {redo !== null && (
          <Button variant="secondary" disabled={busy} onClick={() => setRedo(null)}>
            {FOLDER_TEXT.back}
          </Button>
        )}
        {canRemove && redo === null && !confirmRemove && (
          <Button variant="secondary" disabled={busy} onClick={() => setConfirmRemove(true)}>
            {FOLDER_TEXT.removeFromFolder}
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack}>
          {FOLDER_TEXT.backToFolder}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
