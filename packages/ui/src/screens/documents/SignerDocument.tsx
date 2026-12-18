import { HomeBackButton } from "../../components/HomeBackButton.js";
import { EXTERNAL_DOC_LIMITS, paraphAllPages, withPlacement, type ClientDto, type ExternalDocumentDto, type ImportRefusal, type Placement } from "@timbak/shared";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { BandeauAnnuler, type Scheduled } from "../../components/BandeauAnnuler.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { RadioGroup, RadioOption } from "../../components/shadcn/radio-group.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { DOC_TEXT, importRefusalText, signErrorText } from "./documents-text.js";
import { PdfPage, usePdf } from "./PdfPage.js";

/** Version de départ : la dernière (nouvelle pose sur le document signé) ou l'original (« Recommencer »). */
export type SignBase = "latest" | 0;

const IMPORT_CODES = new Set(["PAS_UN_PDF", "PDF_ILLISIBLE", "PDF_PROTEGE", "FORMULAIRE_DYNAMIQUE", "TROP_DE_PAGES", "TROP_GROS", "PLACE_PLEINE", "CLIENT_INTROUVABLE"]);

/**
 * « Signer un document » (T3.3 étape 1, ADR-041). Import d'un PDF, pose des blocs par clic, [Signer] → bandeau de
 * 5 s tenu par l'écran : rien ne part au serveur avant la fin du délai, et quitter l'écran pendant le délai annule
 * (signature = niveau 3, écart assumé à ADR-040). On signe ce qu'on a vu : version et empreinte affichées.
 */
export function SignerDocument(props: {
  api: ApiClient;
  id: string | null;
  base: SignBase;
  onImported: (id: string) => void;
  /** `folder` : pièce d'un dossier administratif, où est allée la version signée. */
  onSigned: (id: string, folder?: string) => void;
  onList: () => void;
  onSignature: () => void;
  onIdentity: () => void;
  onBack: () => void;
}) {
  if (props.id === null) return <ImportDocument api={props.api} onImported={props.onImported} onList={props.onList} onBack={props.onBack} />;
  return <PlaceBlocks {...props} id={props.id} />;
}

function ImportDocument(props: { api: ApiClient; onImported: (id: string) => void; onList: () => void; onBack: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [clients, setClients] = useState<ClientDto[]>([]);
  const [clientId, setClientId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    props.api.clients().then(
      (l) => alive && setClients(l),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [props.api]);

  function choose(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null;
    e.target.value = "";
    setError(null);
    if (!f) return;
    // Même limite que le serveur, vérifiée avant l'envoi.
    if (f.size > EXTERNAL_DOC_LIMITS.maxBytes) return setError(importRefusalText("TROP_GROS"));
    setFile(f);
    // Coupé caractère par caractère (jamais une moitié d'emoji), dans la limite du serveur.
    const chars = [...f.name.replace(/\.pdf$/i, "").trim()];
    while (chars.join("").length > EXTERNAL_DOC_LIMITS.titleMax) chars.pop();
    setTitle(chars.join("").trim() || "Document");
  }

  async function upload() {
    if (!file) return;
    const name = title.trim();
    if (!name) return setError("Donnez un nom au document.");
    setBusy(true);
    setError(null);
    try {
      const doc = await props.api.importDocument(file, name, clientId || null);
      props.onImported(doc.id);
    } catch (e) {
      setError(e instanceof ApiError && IMPORT_CODES.has(e.code) ? importRefusalText(e.code as ImportRefusal) : errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <StepScreen step={null} title={DOC_TEXT.home}>
      <p className="text-base text-text-body">{DOC_TEXT.chooseHelp}</p>
      {error && <Message tone="warning">{error}</Message>}
      <input ref={input} type="file" accept="application/pdf,.pdf" className="sr-only" aria-label={DOC_TEXT.choose} onChange={choose} data-testid="choisir-pdf" />
      {file && (
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
          <Label className="flex flex-col gap-2">
            {DOC_TEXT.nameLabel}
            <Input value={title} maxLength={EXTERNAL_DOC_LIMITS.titleMax} onChange={(e) => setTitle(e.target.value)} />
          </Label>
          {clients.length > 0 && (
            <Label className="flex flex-col gap-2">
              {DOC_TEXT.clientLabel}
              <select
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                className="min-h-12 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary"
              >
                <option value="">{DOC_TEXT.noClient}</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Label>
          )}
        </fieldset>
      )}
      <BottomActions>
        {file ? (
          <>
            <Button onClick={() => void upload()} disabled={busy}>
              {busy ? DOC_TEXT.importing : "Continuer"}
            </Button>
            <Button variant="secondary" onClick={() => input.current?.click()} disabled={busy}>
              Choisir un autre PDF
            </Button>
          </>
        ) : (
          <Button onClick={() => input.current?.click()}>{DOC_TEXT.choose}</Button>
        )}
        <Button variant="secondary" onClick={props.onList} disabled={busy}>
          {DOC_TEXT.listTitle}
        </Button>
        <HomeBackButton onClick={props.onBack} disabled={busy}>
          Retour à l'accueil
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}

type Ready = { doc: ExternalDocumentDto; seq: number; sha256: string; latestSeq: number; bytes: Uint8Array };

function PlaceBlocks(props: { api: ApiClient; id: string; base: SignBase; onSigned: (id: string, folder?: string) => void; onSignature: () => void; onIdentity: () => void; onBack: () => void }) {
  const [ready, setReady] = useState<Ready | null>(null);
  const [reload, setReload] = useState(0);
  const [hasSignature, setHasSignature] = useState<boolean | null>(null);
  const [hasStamp, setHasStamp] = useState<boolean | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState<Placement["kind"]>("COMPLET");
  const [size, setSize] = useState<Placement["size"]>("NORMAL");
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; code?: string } | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "info" } | null>(null);
  const { doc: pdf, error: pdfError } = usePdf(ready?.bytes ?? null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const doc = await props.api.document(props.id);
      const latest = doc.versions.at(-1)!;
      const from = props.base === 0 ? doc.versions[0]! : latest;
      const blob = await props.api.documentFile(doc.id, from.seq);
      if (!blob) throw new ApiError(404, "INTROUVABLE");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (alive) setReady({ doc, seq: from.seq, sha256: from.sha256, latestSeq: latest.seq, bytes });
    })().catch((e: unknown) => alive && setError({ text: e instanceof ApiError && e.status === 410 ? signErrorText("FICHIER_PURGE") : errorMessage(e) }));
    return () => {
      alive = false;
    };
  }, [props.api, props.id, props.base, reload]);

  useEffect(() => {
    let alive = true;
    props.api.signatureBlob().then(
      (b) => alive && setHasSignature(b !== null),
      () => alive && setHasSignature(true),
    );
    props.api.stampBlob().then(
      (b) => alive && setHasStamp(b !== null),
      () => alive && setHasStamp(true),
    );
    return () => {
      alive = false;
    };
  }, [props.api]);

  const pageCount = ready?.doc.pageCount ?? 1;
  const here = placements.find((p) => p.page === page) ?? null;
  const locked = busy || scheduled.length > 0;

  function place(x: number, y: number) {
    if (locked) return;
    setError(null);
    setPlacements((l) => withPlacement(l, { page, x, y, size, kind }));
  }
  /** Changer la taille ou le type met à jour le bloc de la page affichée. */
  function restyle(next: { size?: Placement["size"]; kind?: Placement["kind"] }) {
    if (next.size) setSize(next.size);
    if (next.kind) setKind(next.kind);
    if (here) setPlacements((l) => withPlacement(l, { ...here, ...next }));
  }

  function askSign() {
    if (!ready || placements.length === 0) return;
    setError(null);
    if (hasSignature === false) return setError({ text: DOC_TEXT.noSignature, code: "SIGNATURE_MANQUANTE" });
    if (hasStamp === false && placements.some((p) => p.kind === "COMPLET")) return setError({ text: DOC_TEXT.noIdentity, code: "IDENTITE_MANQUANTE" });
    setScheduled([{ id: "signature", deadline: Date.now() + 5000, label: DOC_TEXT.undo }]);
  }

  async function sign() {
    setScheduled([]);
    if (!ready) return;
    setBusy(true);
    try {
      const r = await props.api.signDocument(ready.doc.id, { expectedSha256: ready.sha256, baseSeq: ready.seq, expectedLatestSeq: ready.latestSeq, placements });
      props.onSigned(ready.doc.id, r.folder);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "AUTRE";
      setError({ text: e instanceof ApiError && e.status !== 0 ? signErrorText(code) : errorMessage(e), code });
      setBusy(false);
      if (code === "DOCUMENT_CHANGE") {
        setPlacements([]);
        setReload((n) => n + 1);
      }
    }
  }

  const title = ready ? ready.doc.title : DOC_TEXT.loading;
  const warnPrior = ready !== null && ready.doc.hasPriorSignature && !acknowledged;

  if (warnPrior)
    return (
      <StepScreen step={null} title={title}>
        <Message tone="pending">{DOC_TEXT.priorSignature}</Message>
        <BottomActions>
          <Button onClick={() => setAcknowledged(true)}>{DOC_TEXT.signAnyway}</Button>
          <Button variant="secondary" onClick={props.onBack}>
            {DOC_TEXT.back}
          </Button>
        </BottomActions>
      </StepScreen>
    );

  return (
    <StepScreen step={null} title={title} wide>
      {error && (
        <div className="flex flex-col gap-2">
          <Message tone="warning">{error.text}</Message>
          {error.code === "SIGNATURE_MANQUANTE" && (
            <Button variant="secondary" onClick={props.onSignature}>
              {DOC_TEXT.saveSignature}
            </Button>
          )}
          {error.code === "IDENTITE_MANQUANTE" && (
            <Button variant="secondary" onClick={props.onIdentity}>
              {DOC_TEXT.completeIdentity}
            </Button>
          )}
        </div>
      )}
      {ready && (
        <div className="flex flex-col gap-6 md:flex-row md:items-start">
          <div className="flex min-w-0 flex-col gap-3 md:flex-1">
            <p className="text-base text-text-body">{here ? DOC_TEXT.placeHelpDone : DOC_TEXT.placeHelp}</p>
            {pdf ? (
              <PdfPage doc={pdf} page={page} ghosts={placements.filter((p) => p.page === page)} onPlace={locked ? undefined : place} label={`${DOC_TEXT.page} ${page} sur ${pageCount}`} />
            ) : (
              <p className="text-base text-text-body">{pdfError ? DOC_TEXT.pageError : DOC_TEXT.loading}</p>
            )}
            {pageCount > 1 && (
              <div className="flex items-center gap-3">
                <Button variant="secondary" className="w-auto" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} aria-label={DOC_TEXT.previous}>
                  ‹
                </Button>
                <p className="amount flex-1 text-center text-base text-text-body">
                  {DOC_TEXT.page} {page} sur {pageCount}
                </p>
                <Button variant="secondary" className="w-auto" onClick={() => setPage((p) => Math.min(pageCount, p + 1))} disabled={page === pageCount} aria-label={DOC_TEXT.next}>
                  ›
                </Button>
              </div>
            )}
          </div>
          <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4 border-0 p-0 md:w-80">
            <RadioGroup value={kind} onValueChange={(v) => restyle({ kind: v as Placement["kind"] })} aria-label="Bloc">
              <RadioOption value="COMPLET" label={DOC_TEXT.kindFull} />
              <RadioOption value="PARAPHE" label={DOC_TEXT.kindInitials} />
            </RadioGroup>
            <RadioGroup value={size} onValueChange={(v) => restyle({ size: v as Placement["size"] })} aria-label={DOC_TEXT.size} className="flex-row">
              <RadioOption value="PETIT" label="Petit" />
              <RadioOption value="NORMAL" label="Normal" />
              <RadioOption value="GRAND" label="Grand" />
            </RadioGroup>
            {pageCount > 1 && (
              <Button variant="secondary" onClick={() => setPlacements((l) => [...l, ...paraphAllPages(pageCount, l)].sort((a, b) => a.page - b.page))}>
                {DOC_TEXT.paraphAll}
              </Button>
            )}
            {here && (
              <Button variant="link" onClick={() => setPlacements((l) => l.filter((p) => p.page !== page))}>
                {DOC_TEXT.removeBlock}
              </Button>
            )}
            <p className="text-base text-text-muted" aria-live="polite">
              {placements.length === 0 ? "Aucun bloc posé." : `${placements.length} bloc${placements.length > 1 ? "s" : ""} posé${placements.length > 1 ? "s" : ""} (page${placements.length > 1 ? "s" : ""} ${placements.map((p) => p.page).join(", ")}).`}
            </p>
            <p className="text-base text-text-muted">{DOC_TEXT.flatten}</p>
          </fieldset>
        </div>
      )}
      <BottomActions>
        {ready && (
          <Button onClick={askSign} disabled={locked || placements.length === 0}>
            {busy ? DOC_TEXT.signing : DOC_TEXT.sign}
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack} disabled={busy}>
          {DOC_TEXT.back}
        </Button>
      </BottomActions>
      <BandeauAnnuler
        scheduled={scheduled}
        message={message}
        onCancel={() => {
          setScheduled([]);
          setMessage({ text: DOC_TEXT.cancelled, tone: "info" });
          setTimeout(() => setMessage(null), 4000);
        }}
        onElapsed={() => void sign()}
      />
    </StepScreen>
  );
}
