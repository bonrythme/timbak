import type { EinvoiceStatusDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { activationBlockedText, connectionText } from "./einvoice-label.js";
import { frDateIn, frTimeIn } from "../quotes/quote-label.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

const TONE_CLASS = { ok: "text-status-success", pending: "text-status-pending", muted: "text-text-muted" } as const;

/**
 * Réglages › Factures électroniques (T2.4 étape 3a, ADR-032). Le seul bouton qui ouvre l'inscription à la plateforme
 * officielle (contrôle d'identité payé par Timbak) : le lien est fabriqué par le serveur, sous ses verrous.
 */
export function ActiverFactures(props: { api: ApiClient; refreshKey: number; onVerifySiret: () => void; onReports?: () => void; onBack: () => void }) {
  const tz = useOrgTimeZone();
  const [s, setS] = useState<EinvoiceStatusDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    props.api.einvoiceStatus().then(
      (x) => alive && setS(x),
      (e) => alive && setError(errorMessage(e, "recues")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey, reload]);

  async function act(run: () => Promise<unknown>, done: string | null) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await run();
      if (done) setInfo(done);
      setReload((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e, "recues"));
    } finally {
      setBusy(false);
    }
  }

  async function activate() {
    await act(async () => {
      const { url } = await props.api.einvoiceActivate();
      window.open(url, "_blank", "noopener");
    }, "Terminez l'inscription dans la page ouverte, puis revenez ici.");
  }

  const state = s ? connectionText(s.state) : null;
  const blocked = s ? activationBlockedText(s.blockedReason) : null;
  const reconnect = s?.state === "A_RECONNECTER" || s?.state === "DEBRANCHE";
  return (
    <StepScreen step={null} title="Factures électroniques">
      {error && <Message tone="warning">{error}</Message>}
      {info && <Message tone="info">{info}</Message>}
      {s && (
        <>
          {s.state === "AUCUN" ? (
            <p className="text-base text-text-body">Depuis le 1er septembre 2026, vos fournisseurs peuvent vous envoyer leurs factures par voie électronique. Timbak les reçoit pour vous.</p>
          ) : (
            <p className={`text-base font-semibold ${TONE_CLASS[state!.tone]}`} aria-label="État">
              {state!.text}
            </p>
          )}
          {s.state === "NON_INSCRIT" && (
            <section aria-label="Autre plateforme" className="flex flex-col gap-2">
              <p className="text-base text-text-body">Vos factures arrivent aujourd'hui sur une autre plateforme. Les faire arriver dans Timbak à partir d'aujourd'hui ?</p>
              <Button className="self-start" disabled={busy} onClick={() => void act(() => props.api.einvoiceDirectory(), "C'est fait : vos factures arriveront ici.")}>
                Les recevoir ici
              </Button>
            </section>
          )}
          {s.state === "ACTIF" && s.lastSyncAt && <p className="text-base text-text-muted">Dernière lecture : {frDateIn(s.lastSyncAt, tz)} à {frTimeIn(s.lastSyncAt, tz)}</p>}
          {blocked && <Message tone="pending">{blocked}</Message>}
          {s.state === "ACTIF" && props.onReports && (
            <Button variant="secondary" className="self-start" onClick={props.onReports}>
              Mes déclarations
            </Button>
          )}
          {s.blockedReason === "SIRET_A_COMPLETER" && (
            <Button variant="secondary" className="self-start" onClick={props.onVerifySiret}>
              Vérifier mon SIRET
            </Button>
          )}
          {s.state !== "AUCUN" && !reconnect && !confirmOff && (
            <Button variant="link" className="self-start px-0" onClick={() => setConfirmOff(true)}>
              Débrancher
            </Button>
          )}
          {confirmOff && (
            <section aria-label="Débrancher" className="flex flex-col gap-2">
              <p className="text-base text-text-body">Timbak ne lira plus vos factures fournisseurs. Elles continueront d'arriver sur la plateforme officielle, et reviendront ici si vous rebranchez.</p>
              <div className="flex gap-2">
                <Button variant="secondary" disabled={busy} onClick={() => void act(() => props.api.einvoiceDisconnect(), "Débranché.").then(() => setConfirmOff(false))}>
                  Débrancher
                </Button>
                <Button variant="link" onClick={() => setConfirmOff(false)}>
                  Garder
                </Button>
              </div>
            </section>
          )}
        </>
      )}
      <BottomActions>
        {s?.canActivate && (
          <>
            <Button disabled={busy} onClick={() => void activate()}>
              {reconnect ? "Reconnecter" : "Activer mes factures électroniques"}
            </Button>
            <p className="text-base text-text-muted">Vous allez créer votre accès chez SuperPDP, la plateforme officielle utilisée par Timbak (2 minutes, pièce d'identité demandée).</p>
          </>
        )}
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
