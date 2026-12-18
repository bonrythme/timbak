import { useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Message } from "../onboarding/common.js";
import { filedPhotoText, folderErrorText } from "../folders/folders-text.js";

export interface PhotoTarget {
  folderId: string;
  folderTitle: string;
  pieceId: string;
  label: string;
}

const codeOf = (e: unknown) => (typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "");

/**
 * « Ranger dans le dossier » sous une photo du terrain (T3.3 PR 2b, ADR-042) : choisir la pièce du dossier
 * administratif de la mission ; la photo y est copiée à l'identique, puis l'avis automatique est préparé.
 */
export function RangerPhoto(props: { api: ApiClient; missionId: string; reportId: string; targets: PhotoTarget[]; onFiled: () => void; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const several = new Set(props.targets.map((t) => t.folderId)).size > 1;

  function show(o: boolean) {
    setOpen(o);
    props.onOpenChange?.(o);
  }

  async function file(t: PhotoTarget) {
    setBusy(true);
    setError(null);
    try {
      await props.api.fileReportToFolder(props.missionId, props.reportId, t.pieceId);
      setDone(filedPhotoText(t.label));
      show(false);
      props.onFiled();
    } catch (e) {
      setError(folderErrorText(codeOf(e)) ?? errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) return <p className="text-base text-status-success">{done}</p>;
  if (props.targets.length === 0) return null;
  if (!open)
    return (
      <Button variant="link" className="self-start" onClick={() => show(true)}>
        Ranger dans le dossier
      </Button>
    );
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Choisir la pièce">
      <p className="text-base text-text-body">Dans quelle pièce ranger cette photo ?</p>
      {props.targets.map((t) => (
        <Button key={t.pieceId} data-full variant="secondary" disabled={busy} className="justify-start" onClick={() => void file(t)}>
          {several ? `${t.label} · ${t.folderTitle}` : t.label}
        </Button>
      ))}
      {error && <Message tone="warning">{error}</Message>}
      <Button variant="link" className="self-start" disabled={busy} onClick={() => show(false)}>
        Fermer
      </Button>
    </div>
  );
}
