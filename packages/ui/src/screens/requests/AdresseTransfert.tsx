import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient, type InboundAddressView } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { REQUEST_TEXT, requestErrorText } from "./requests-text.js";

const errCode = (e: unknown) => (typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "");
const SLOTS = [0, 1, 2] as const;

/**
 * « Mon adresse de transfert » (T4.1 étape 2, PR 2b, ADR-045) : une adresse à laquelle le dirigeant transfère l'email
 * d'un client ; seuls son email de connexion et 3 adresses ajoutées sont acceptés. Un seul bouton principal.
 */
export function AdresseTransfert(props: { api: ApiClient; onBack: () => void }) {
  const [v, setV] = useState<InboundAddressView | null>(null);
  const [senders, setSenders] = useState<string[]>(["", "", ""]);
  const [confirm, setConfirm] = useState<"renew" | "revoke" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function take(x: InboundAddressView) {
    setV(x);
    setSenders(SLOTS.map((i) => x.senders[i] ?? ""));
  }

  useEffect(() => {
    let alive = true;
    props.api.inboundAddress().then(
      (x) => alive && take(x),
      (e: unknown) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api]);

  async function run(fn: () => Promise<InboundAddressView>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      take(await fn());
      setNotice(done);
    } catch (e) {
      setError(requestErrorText(errCode(e)) ?? errorMessage(e));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  async function copy() {
    const a = v?.address;
    if (!a) return;
    await navigator.clipboard?.writeText(a).then(
      () => setNotice("Adresse copiée."),
      () => setNotice(a),
    );
  }
  function saveSenders(e: FormEvent) {
    e.preventDefault();
    const list = [...new Set(senders.map((s) => s.trim().toLowerCase()).filter(Boolean))];
    if (list.some((s) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))) return setError("Une des adresses n'est pas un email valable.");
    void run(() => props.api.setInboundSenders(list), "Adresses enregistrées.");
  }

  return (
    <StepScreen step={null} title={REQUEST_TEXT.inboundTitle}>
      <p className="text-base text-text-body">{REQUEST_TEXT.inboundIntro}</p>
      {error && <Message tone="warning">{error}</Message>}
      {notice && <Message tone="info">{notice}</Message>}
      {v && !v.available && <p className="text-base text-text-muted">{REQUEST_TEXT.inboundUnavailable}</p>}
      {v?.address && (
        <>
          <p className="break-all rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary" aria-label="Votre adresse de transfert">
            {v.address}
          </p>
          {/* Copier juste sous l'adresse (retouche de Nicolas, 16/12). */}
          {!confirm && <Button onClick={() => void copy()}>Copier l'adresse</Button>}
          <ol className="flex list-decimal flex-col gap-1 pl-6 text-base text-text-body">
            {REQUEST_TEXT.inboundSteps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <p className="text-base text-text-muted">{REQUEST_TEXT.inboundPerDay}</p>
        </>
      )}
      {v?.available && (
        <form id="expediteurs" onSubmit={saveSenders} className="flex flex-col gap-3">
          <h2 className="text-base font-semibold text-text-primary">{REQUEST_TEXT.inboundSenders}</h2>
          <p className="text-base text-text-body">{REQUEST_TEXT.inboundSendersHint}</p>
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3 border-0 p-0">
            {SLOTS.map((i) => (
              <Label key={i} className="flex flex-col gap-2">
                {REQUEST_TEXT.inboundSenderLabel(i + 1)}
                <Input type="email" maxLength={254} value={senders[i]} onChange={(e) => setSenders(senders.map((s, j) => (j === i ? e.target.value : s)))} />
              </Label>
            ))}
          </fieldset>
          <Button type="submit" variant="secondary" disabled={busy}>
            {REQUEST_TEXT.inboundSaveSenders}
          </Button>
        </form>
      )}
      {confirm && <p className="text-base text-text-body">{confirm === "renew" ? REQUEST_TEXT.inboundRenewConfirm : REQUEST_TEXT.inboundRevokeConfirm}</p>}
      <BottomActions>
        {confirm ? (
          <>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void run(() => (confirm === "renew" ? props.api.renewInboundAddress() : props.api.revokeInboundAddress()), confirm === "renew" ? "Nouvelle adresse prête." : "Adresse coupée.")}
            >
              {confirm === "renew" ? REQUEST_TEXT.yesRenewInbound : REQUEST_TEXT.yesRevokeInbound}
            </Button>
            <Button variant="link" onClick={() => setConfirm(null)}>
              {REQUEST_TEXT.cancel}
            </Button>
          </>
        ) : (
          v?.available && (
            <>
              {!v.address && (
                <Button disabled={busy} onClick={() => void run(() => props.api.renewInboundAddress(), "Votre adresse est prête.")}>
                  {REQUEST_TEXT.inboundCreate}
                </Button>
              )}
              {v.address && (
                <>
                  <Button variant="secondary" disabled={busy} onClick={() => setConfirm("renew")}>
                    {REQUEST_TEXT.inboundRenew}
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => setConfirm("revoke")}>
                    {REQUEST_TEXT.inboundRevoke}
                  </Button>
                </>
              )}
            </>
          )
        )}
        <Button variant="secondary" onClick={props.onBack}>
          {REQUEST_TEXT.back}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
