import type { InvoiceExtraction } from "@timbak/shared";
import { useState } from "react";
import { ApiError, type ApiClient } from "../../api/client.js";
import { buttonVariants } from "../../components/shadcn/button.js";
import { cn } from "../../lib/utils.js";

const MAX_FILES = 2;
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Bouton « Remplir à partir de 2 anciennes factures » (ADR-024). Chaque PDF part seul vers le serveur, qui renvoie
 * ce qu'il a lu sans rien enregistrer ; l'écran parent fait la proposition et le dirigeant enregistre lui-même.
 */
export function ImportFactures(props: { api: ApiClient; disabled: boolean; onRead: (extractions: InvoiceExtraction[], messages: string[]) => void; onBusyChange?: (busy: boolean) => void }) {
  const [busy, setBusy] = useState(false);

  async function readAll(list: FileList | null) {
    if (!list || list.length === 0) return;
    setBusy(true);
    props.onBusyChange?.(true);
    const files = [...list];
    const messages: string[] = [];
    const extractions: InvoiceExtraction[] = [];
    if (files.length > MAX_FILES) messages.push("Deux factures au maximum : seules les deux premières sont lues.");
    for (const file of files.slice(0, MAX_FILES)) {
      const name = `« ${file.name} »`;
      if (file.size > MAX_BYTES) {
        messages.push(`${name} est trop lourd (5 Mo maximum).`);
        continue;
      }
      try {
        const r = await props.api.proposeMemory(file);
        if (r.ok) extractions.push(r.extraction);
        else if (r.reason === "PAS_UNE_FACTURE") messages.push(`${name} ne ressemble pas à une facture ou à un devis.`);
        else if (r.reason === "ILLISIBLE") messages.push(`Nous n'avons pas pu lire ${name}.`);
        else if (r.reason === "BUDGET") {
          messages.push("L'assistant a atteint son budget du mois. Remplissez les questions ci-dessous.");
          break;
        } else {
          messages.push("La lecture des factures est indisponible pour le moment. Remplissez les questions ci-dessous.");
          break;
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 415) messages.push(`${name} n'est pas un PDF.`);
        else if (err instanceof ApiError && err.status === 413) messages.push(`${name} est trop lourd (5 Mo maximum).`);
        else {
          messages.push("La lecture des factures est indisponible pour le moment. Remplissez les questions ci-dessous.");
          break;
        }
      }
    }
    setBusy(false);
    props.onBusyChange?.(false);
    props.onRead(extractions, messages);
  }

  const off = busy || props.disabled;
  return (
    <label className={cn(buttonVariants({ variant: "secondary" }), "cursor-pointer", off && "pointer-events-none opacity-60")} aria-busy={busy}>
      {busy ? "Lecture de vos factures…" : "Remplir à partir de 2 anciennes factures"}
      <input
        type="file"
        accept="application/pdf"
        multiple
        className="sr-only"
        aria-label="Remplir à partir de 2 anciennes factures"
        disabled={off}
        onChange={(e) => {
          const input = e.currentTarget;
          void readAll(input.files).finally(() => (input.value = ""));
        }}
      />
    </label>
  );
}
