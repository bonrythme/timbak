import { HomeBackButton } from "../../components/HomeBackButton.js";
import { useState } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { defaultMonth, defaultYear, EXPORT_TEXT, exportFileName, monthChoices, yearChoices } from "../clients/clients-text.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";

/**
 * « Pour mon comptable » (Classeur, ADR-043), ordinateur seulement : un mois ou l'année, dossiers administratifs sur
 * demande (case décochée), [Télécharger] principal. Le serveur refuse avant le premier octet si c'est trop gros.
 */
export function PourMonComptable(props: { api: ApiClient; today: string; companyName: string; onBack: () => void }) {
  const [kind, setKind] = useState<"MOIS" | "ANNEE">("MOIS");
  const [month, setMonth] = useState(defaultMonth(props.today));
  const [year, setYear] = useState(defaultYear(props.today));
  const [folders, setFolders] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "info" | "warning" | "pending"; text: string } | null>(null);

  async function download() {
    const period = kind === "MOIS" ? { month } : { year };
    setBusy(true);
    setMsg({ tone: "info", text: EXPORT_TEXT.preparing });
    try {
      const b = await props.api.exportAccountant(period, folders);
      if (!b) return setMsg({ tone: "warning", text: errorMessage(null) });
      const url = URL.createObjectURL(b);
      const a = document.createElement("a");
      a.href = url;
      a.download = exportFileName(props.companyName, period);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setMsg({ tone: "info", text: EXPORT_TEXT.done });
    } catch (e) {
      const status = e instanceof ApiError ? e.status : null;
      setMsg(status === 413 ? { tone: "pending", text: EXPORT_TEXT.tooBig } : status === 429 ? { tone: "pending", text: EXPORT_TEXT.busy } : { tone: "warning", text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <StepScreen step={null} title={EXPORT_TEXT.title}>
      <p className="text-base text-text-body">{EXPORT_TEXT.intro}</p>
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
        <div role="radiogroup" aria-label={EXPORT_TEXT.title} className="grid grid-cols-2 gap-2">
          {(["MOIS", "ANNEE"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => setKind(k)}
              className={`min-h-12 rounded-full border px-4 text-base ${kind === k ? "border-accent-primary text-text-primary" : "border-[var(--border-card)] text-text-body"}`}
            >
              {k === "MOIS" ? EXPORT_TEXT.oneMonth : EXPORT_TEXT.wholeYear}
            </button>
          ))}
        </div>
        {kind === "MOIS" ? (
          <Label className="flex flex-col gap-2">
            {EXPORT_TEXT.month}
            <select className={selectClass} value={month} onChange={(e) => setMonth(e.target.value)}>
              {monthChoices(props.today).map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </Label>
        ) : (
          <Label className="flex flex-col gap-2">
            {EXPORT_TEXT.year}
            <select className={selectClass} value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {yearChoices(props.today).map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </Label>
        )}
        <div className="flex flex-col gap-1">
          <CheckboxOption label={EXPORT_TEXT.folders} checked={folders} onCheckedChange={(v) => setFolders(v === true)} />
          <p className="text-base text-text-muted">{EXPORT_TEXT.foldersHelp}</p>
        </div>
      </fieldset>
      {msg && (
        <Message tone={msg.tone}>
          <span aria-live="polite">{msg.text}</span>
        </Message>
      )}
      <details className="text-base text-text-body">
        <summary className="min-h-12 cursor-pointer py-3">{EXPORT_TEXT.helpTitle}</summary>
        <p>{EXPORT_TEXT.help}</p>
      </details>
      <BottomActions>
        <Button disabled={busy} onClick={() => void download()}>
          {EXPORT_TEXT.download}
        </Button>
        <HomeBackButton onClick={props.onBack}>
          {EXPORT_TEXT.back}
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}
