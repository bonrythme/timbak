import { useEffect, useState } from "react";
import { errorMessage, type ApiClient, type RequestLinkView } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { REQUEST_TEXT, requestErrorText } from "./requests-text.js";

const errCode = (e: unknown) => (typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "");

/**
 * « Mon lien de demande » (T4.1 étape 2, ADR-045) : page publique à partager (site, SMS, WhatsApp, QR code).
 * Activer ou renouveler exige raison sociale et SIRET (sinon « Compléter mon entreprise »). Un seul bouton principal.
 */
export function LienDemande(props: { api: ApiClient; onIdentity: () => void; onBack: () => void }) {
  const [link, setLink] = useState<RequestLinkView | null>(null);
  const [confirm, setConfirm] = useState<"renew" | "revoke" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; identity: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    props.api.requestLink().then(
      (l) => alive && setLink(l),
      (e: unknown) => alive && setError({ text: errorMessage(e), identity: false }),
    );
    return () => {
      alive = false;
    };
  }, [props.api]);

  async function run(fn: () => Promise<RequestLinkView>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setLink(await fn());
      setNotice(done);
    } catch (e) {
      const code = errCode(e);
      setError({ text: requestErrorText(code) ?? errorMessage(e), identity: code === "IDENTITE_MANQUANTE" });
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  async function copy() {
    if (!link?.url) return;
    const url = link.url;
    await navigator.clipboard?.writeText(url).then(
      () => setNotice(REQUEST_TEXT.copied),
      () => setNotice(url),
    );
  }

  return (
    <StepScreen step={null} title={REQUEST_TEXT.linkTitle}>
      <p className="text-base text-text-body">{REQUEST_TEXT.linkIntro}</p>
      {error && <Message tone="warning">{error.text}</Message>}
      {notice && <Message tone="info">{notice}</Message>}
      {link && !link.available && <p className="text-base text-text-muted">{REQUEST_TEXT.linkUnavailable}</p>}
      {link?.available && link.active && link.url && (
        <p className="break-all rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary" aria-label="Votre lien">
          {link.url}
        </p>
      )}
      {link?.available && <p className="text-base text-text-body">{REQUEST_TEXT.linkHint}</p>}
      {confirm && <p className="text-base text-text-body">{confirm === "renew" ? REQUEST_TEXT.renewConfirm : REQUEST_TEXT.revokeConfirm}</p>}
      <BottomActions>
        {error?.identity && <Button onClick={props.onIdentity}>{REQUEST_TEXT.completeCompany}</Button>}
        {confirm ? (
          <>
            <Button variant="secondary" disabled={busy} onClick={() => void run(() => (confirm === "renew" ? props.api.renewRequestLink() : props.api.revokeRequestLink()), confirm === "renew" ? "Nouveau lien prêt." : "Lien coupé.")}>
              {confirm === "renew" ? REQUEST_TEXT.yesRenew : REQUEST_TEXT.yesRevoke}
            </Button>
            <Button variant="link" onClick={() => setConfirm(null)}>
              {REQUEST_TEXT.cancel}
            </Button>
          </>
        ) : (
          link?.available && (
            <>
              {link.active ? (
                !error?.identity && <Button onClick={() => void copy()}>{REQUEST_TEXT.copy}</Button>
              ) : (
                !error?.identity && (
                  <Button disabled={busy} onClick={() => void run(() => props.api.renewRequestLink(), "Votre lien est prêt.")}>
                    {REQUEST_TEXT.activate}
                  </Button>
                )
              )}
              {link.active && (
                <>
                  <Button variant="secondary" disabled={busy} onClick={() => setConfirm("renew")}>
                    {REQUEST_TEXT.renew}
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => setConfirm("revoke")}>
                    {REQUEST_TEXT.revoke}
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
