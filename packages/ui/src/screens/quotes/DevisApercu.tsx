import type { QuoteDetailDto, QuoteSettings } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { BLOCKER_TEXT } from "./quote-label.js";
import { QuoteBody } from "./QuoteBody.js";

/**
 * Aperçu avant signature (T2.2). Un seul bouton principal : « Signer et tamponner ».
 * C'est le serveur qui numérote, fige les prix et taux, appose signature et tampon (niveau 3 : jamais l'assistant).
 */
export function DevisApercu(props: { api: ApiClient; id: string; onSigned: (q: QuoteDetailDto) => void; onEdit: (q: QuoteDetailDto) => void; onSignature: () => void; onTaxes: () => void; onBack: () => void; backLabel?: string | undefined }) {
  const [q, setQ] = useState<QuoteDetailDto | null>(null);
  const [settings, setSettings] = useState<QuoteSettings | null>(null);
  const [sig, setSig] = useState<{ signature: string | null; stamp: string | null }>({ signature: null, stamp: null });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const urls: string[] = [];
    const url = (b: Blob | null) => (b ? (urls.push(URL.createObjectURL(b)), urls[urls.length - 1]!) : null);
    props.api.quoteSettings().then((s) => alive && setSettings(s), () => undefined);
    props.api.quote(props.id).then(
      (d) => {
        if (!alive) return;
        setQ(d);
        // Images demandées seulement si elles existent (pas d'erreur inutile dans la console).
        const noSignature = d.signBlockers.includes("SIGNATURE_MANQUANTE");
        const noIdentity = d.signBlockers.includes("IDENTITE_MANQUANTE");
        Promise.all([noSignature ? null : props.api.signatureBlob().catch(() => null), noIdentity ? null : props.api.stampBlob().catch(() => null)]).then(
          ([s, t]) => alive && setSig({ signature: url(s), stamp: url(t) }),
        );
      },
      (e) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [props.api, props.id]);

  async function sign() {
    if (!q) return;
    setBusy(true);
    setError(null);
    try {
      props.onSigned(await props.api.signAndStamp(q.id, { updatedAt: q.updatedAt, totalTtcCents: q.totalTtcCents }));
    } catch (e) {
      setError(errorMessage(e));
      // Le blocage a pu changer entre-temps : on relit le devis.
      props.api.quote(q.id).then(setQ, () => undefined);
      setBusy(false);
    }
  }

  const blockers = q?.signBlockers ?? [];
  return (
    <StepScreen step={null} title="Vérifier avant de signer">
      {error && <Message tone="warning">{error}</Message>}
      {blockers.length > 0 && (
        <section aria-label="Avant de signer" className="flex flex-col gap-2 rounded-[16px] border border-status-pending/40 p-4">
          {blockers.map((b) => {
            const t = BLOCKER_TEXT[b];
            return (
              <div key={b} className="flex flex-col gap-1">
                <p className="text-base text-status-pending">{t.text}</p>
                {t.fix && q && (
                  <Button variant="secondary" onClick={() => (t.fix === "SIGNATURE" ? props.onSignature() : t.fix === "TAXES" ? props.onTaxes() : props.onEdit(q))}>
                    {t.action}
                  </Button>
                )}
              </div>
            );
          })}
        </section>
      )}
      {q && (
        <QuoteBody q={q} settings={settings}>
          <div className="flex items-end gap-4 border-t border-[var(--border-card)] pt-4" aria-label="Signature et tampon">
            <div className="flex flex-col gap-1">
              <p className="text-base text-text-muted">Le dirigeant</p>
              <div className="flex h-24 items-end gap-3">
                {sig.signature ? <img src={sig.signature} alt="Votre signature" className="max-h-20 max-w-32 object-contain" /> : <span className="text-base text-text-muted">Signature</span>}
                {sig.stamp && <img src={sig.stamp} alt="Votre tampon" className="max-h-24 max-w-40 object-contain" />}
              </div>
            </div>
          </div>
          <p className="text-base text-text-muted">Le numéro, la date et votre signature sont ajoutés au moment où vous signez. Ensuite, le devis ne se modifie plus.</p>
        </QuoteBody>
      )}
      <BottomActions>
        <Button onClick={() => void sign()} disabled={busy || !q || blockers.length > 0}>
          Signer et tamponner
        </Button>
        {q && (
          <Button variant="secondary" onClick={() => props.onEdit(q)}>
            Modifier le devis
          </Button>
        )}
        <Button variant="link" onClick={props.onBack}>
          {props.backLabel ?? "Retour à mes devis"}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
