import { documentFileName, type ExternalDocumentDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { DOC_TEXT, docStateLabel, signErrorText, versionLabel } from "./documents-text.js";
import { PdfPage, usePdf } from "./PdfPage.js";
import type { SignBase } from "./SignerDocument.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

/**
 * Un document (T3.3 étape 1) : aperçu de la dernière version, [Envoyer par email] en principal, nouvelle pose,
 * « Recommencer depuis l'original », historique des versions (chacune téléchargeable sur ordinateur).
 */
export function DocumentSigne(props: {
  api: ApiClient;
  id: string;
  refreshKey: number;
  notice: string | null;
  canDownload: boolean;
  onSend: (doc: ExternalDocumentDto) => void;
  onSign: (base: SignBase) => void;
  onBack: () => void;
}) {
  const tz = useOrgTimeZone();
  const [doc, setDoc] = useState<ExternalDocumentDto | null>(null);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const { doc: pdf, error: pdfError } = usePdf(bytes);

  useEffect(() => {
    let alive = true;
    (async () => {
      const d = await props.api.document(props.id);
      if (!alive) return;
      setDoc(d);
      const latest = d.versions.at(-1)!;
      if (latest.purged) return setError(signErrorText("FICHIER_PURGE"));
      const blob = await props.api.documentFile(d.id, latest.seq);
      if (blob && alive) setBytes(new Uint8Array(await blob.arrayBuffer()));
    })().catch((e: unknown) => alive && setError(e instanceof ApiError && e.status === 410 ? signErrorText("FICHIER_PURGE") : errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [props.api, props.id, props.refreshKey]);

  async function download(seq: number) {
    if (!doc) return;
    setError(null);
    try {
      const blob = await props.api.documentFile(doc.id, seq);
      if (!blob) return setError("Ce fichier est introuvable.");
      const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = documentFileName(doc.title, seq > 0);
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 410 ? signErrorText("FICHIER_PURGE") : errorMessage(e));
    }
  }

  const latest = doc?.versions.at(-1) ?? null;
  const signed = latest !== null && latest.seq > 0;
  const tone = doc?.state === "IMPORTE" ? "neutral" : "ok";
  return (
    <StepScreen step={null} title={doc?.title ?? DOC_TEXT.loading} wide>
      {props.notice && (
        <p role="status" className="text-base text-status-success">
          {props.notice}
        </p>
      )}
      {error && <Message tone="warning">{error}</Message>}
      {doc && (
        <p className="text-base text-text-body">
          <span className={TONE_CLASS[tone]}>{docStateLabel(doc.state)}</span>
          {doc.clientName ? ` · ${doc.clientName}` : ""} · <span className="amount">{doc.pageCount}</span> page{doc.pageCount > 1 ? "s" : ""}
        </p>
      )}
      {doc && (
        <div className="flex flex-col gap-6 md:flex-row md:items-start">
          <div className="flex min-w-0 flex-col gap-3 md:flex-1">
            {pdf ? <PdfPage doc={pdf} page={page} label={`${DOC_TEXT.page} ${page} sur ${doc.pageCount}`} /> : <p className="text-base text-text-body">{pdfError ? DOC_TEXT.pageError : DOC_TEXT.loading}</p>}
            {doc.pageCount > 1 && (
              <div className="flex items-center gap-3">
                <Button variant="secondary" className="w-auto" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} aria-label={DOC_TEXT.previous}>
                  ‹
                </Button>
                <p className="amount flex-1 text-center text-base text-text-body">
                  {DOC_TEXT.page} {page} sur {doc.pageCount}
                </p>
                <Button variant="secondary" className="w-auto" onClick={() => setPage((p) => Math.min(doc.pageCount, p + 1))} disabled={page === doc.pageCount} aria-label={DOC_TEXT.next}>
                  ›
                </Button>
              </div>
            )}
          </div>
          <section className="flex min-w-0 flex-col gap-2 md:w-80" aria-label={DOC_TEXT.history}>
            <h2 className="text-base font-semibold text-text-primary">{DOC_TEXT.history}</h2>
            <ul className="flex flex-col gap-2">
              {[...doc.versions].reverse().map((v) => (
                <li key={v.seq} className="flex min-h-12 items-center justify-between gap-3 rounded-[16px] border border-[var(--border-card)] px-4 py-2">
                  <span className="text-base text-text-body">{versionLabel(v, tz)}</span>
                  {props.canDownload && !v.purged && (
                    <Button variant="link" className="w-auto px-2" onClick={() => void download(v.seq)} aria-label={`${DOC_TEXT.download} : ${versionLabel(v, tz)}`}>
                      {DOC_TEXT.download}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
      <BottomActions>
        {doc && signed && <Button onClick={() => props.onSend(doc)}>{DOC_TEXT.send}</Button>}
        {doc && !signed && <Button onClick={() => props.onSign("latest")}>{DOC_TEXT.sign}</Button>}
        {doc && signed && props.canDownload && latest && (
          <Button variant="secondary" onClick={() => void download(latest.seq)}>
            {DOC_TEXT.download}
          </Button>
        )}
        {doc && signed && (
          <Button variant="secondary" onClick={() => props.onSign("latest")}>
            {DOC_TEXT.signElsewhere}
          </Button>
        )}
        {doc && signed && (
          <Button variant="secondary" onClick={() => props.onSign(0)}>
            {DOC_TEXT.restart}
          </Button>
        )}
        {doc && !signed && (
          <Button variant="secondary" onClick={() => props.onSend(doc)}>
            {DOC_TEXT.send}
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack}>
          {DOC_TEXT.listTitle}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
