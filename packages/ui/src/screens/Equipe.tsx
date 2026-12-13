import type { PairingCodeResponse, TeamMember } from "@timbak/shared";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../api/client.js";
import { Field, LinkButton, Notice, PrimaryButton, Screen, SecondaryButton } from "../components/ui.js";

interface ShownCode {
  displayName: string;
  code: string;
}

export function Equipe(props: { api: ApiClient; onBack: () => void }) {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [adding, setAdding] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [shown, setShown] = useState<ShownCode | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setMembers(await props.api.team());
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [props.api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const show = (name: string, r: PairingCodeResponse) => setShown({ displayName: name, code: r.code });

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      show(displayName, await props.api.addFieldUser(displayName));
      setAdding(false);
      setDisplayName("");
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function newCode(m: TeamMember) {
    setError(null);
    try {
      show(m.displayName, await props.api.newPairingCode(m.id));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function disable(m: TeamMember) {
    setError(null);
    try {
      await props.api.disable(m.id);
      setConfirmId(null);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const team = members.filter((m) => m.role === "FIELD");

  return (
    <Screen title="Mon équipe">
      {shown && (
        <section className="flex flex-col gap-3 rounded-[28px] border border-[var(--border-card)] bg-chrome-surface p-6">
          <p className="text-base text-text-body">
            Donnez ce code à {shown.displayName}. Il marche une seule fois, pendant 24 heures.
          </p>
          <p data-testid="code-acces" className="font-mono text-4xl font-semibold tracking-widest text-text-primary">
            {shown.code}
          </p>
          <SecondaryButton onClick={() => setShown(null)}>C'est noté</SecondaryButton>
        </section>
      )}

      {team.length === 0 && !shown && <Notice tone="info">Aucun salarié pour l'instant.</Notice>}
      <ul className="flex flex-col gap-3">
        {team.map((m) => (
          <li key={m.id} className="flex flex-col gap-2 rounded-[16px] bg-chrome-panel p-4">
            <p className="text-base text-text-primary">
              {m.displayName}{" "}
              <span className={m.status === "ACTIVE" ? "text-status-success" : "text-text-muted"}>
                {m.status === "DISABLED" ? "· accès coupé" : m.hasActiveSession ? "· connecté" : "· en attente du code"}
              </span>
            </p>
            {m.status === "ACTIVE" && confirmId !== m.id && (
              <div className="flex gap-2">
                <SecondaryButton onClick={() => void newCode(m)}>Nouveau code</SecondaryButton>
                <SecondaryButton onClick={() => setConfirmId(m.id)}>Couper l'accès</SecondaryButton>
              </div>
            )}
            {confirmId === m.id && (
              <div className="flex flex-col gap-2">
                <p className="text-base text-text-body">{m.displayName} ne pourra plus se connecter. Confirmer ?</p>
                <div className="flex gap-2">
                  <SecondaryButton onClick={() => void disable(m)}>Oui, couper l'accès</SecondaryButton>
                  <SecondaryButton onClick={() => setConfirmId(null)}>Annuler</SecondaryButton>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>

      {error && <Notice tone="warning">{error}</Notice>}
      {adding ? (
        <form className="flex flex-col gap-4" onSubmit={add}>
          <Field label="Prénom du salarié" autoComplete="off" value={displayName} onChange={setDisplayName} />
          <PrimaryButton>Ajouter</PrimaryButton>
        </form>
      ) : (
        <PrimaryButton type="button" onClick={() => setAdding(true)}>
          Ajouter un salarié
        </PrimaryButton>
      )}
      <LinkButton onClick={props.onBack}>Retour</LinkButton>
    </Screen>
  );
}
