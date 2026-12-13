import type { Me, OnboardingState } from "@timbak/shared";
import { useEffect, useMemo, useState } from "react";
import { createApiClient, type TokenStorage } from "./api/client.js";
import { Accueil } from "./screens/Accueil.js";
import { CodeAcces } from "./screens/CodeAcces.js";
import { Connexion } from "./screens/Connexion.js";
import { Equipe } from "./screens/Equipe.js";
import { Inscription } from "./screens/Inscription.js";
import { Parcours } from "./screens/onboarding/Parcours.js";

type View =
  | { name: "chargement" }
  | { name: "connexion"; email?: string; codeSent?: boolean }
  | { name: "inscription" }
  | { name: "code-acces" }
  | { name: "parcours"; me: Me; only?: "TAXES" | "SIGNATURE" }
  | { name: "accueil"; me: Me; onboarding: OnboardingState | null }
  | { name: "equipe"; me: Me };

export interface AppProps {
  apiUrl: string;
  storage?: TokenStorage;
}

/** Navigation simple par état (pas de routeur en T0.2). */
export function App({ apiUrl, storage }: AppProps) {
  const api = useMemo(() => createApiClient(apiUrl, storage ?? window.localStorage), [apiUrl, storage]);
  const [view, setView] = useState<View>({ name: "chargement" });

  /** Après la connexion : le dirigeant passe par le parcours d'inscription tant qu'il n'est pas terminé. */
  async function enter() {
    try {
      const me = await api.me();
      if (me.role !== "ADMIN") return setView({ name: "accueil", me, onboarding: null });
      const onboarding = await api.onboarding();
      setView(onboarding.completed ? { name: "accueil", me: await api.me(), onboarding } : { name: "parcours", me });
    } catch {
      setView({ name: "connexion" });
    }
  }

  useEffect(() => {
    if (api.hasSession()) void enter();
    else setView({ name: "connexion" });
  }, [api]);

  switch (view.name) {
    case "chargement":
      return <main className="min-h-screen" aria-busy="true" />;
    case "connexion":
      return (
        <Connexion
          api={api}
          {...(view.email !== undefined ? { initialEmail: view.email } : {})}
          codeAlreadySent={view.codeSent === true}
          onConnected={() => void enter()}
          onSignup={() => setView({ name: "inscription" })}
          onAccessCode={() => setView({ name: "code-acces" })}
        />
      );
    case "inscription":
      return (
        <Inscription
          api={api}
          onCodeSent={(email) => setView({ name: "connexion", email, codeSent: true })}
          onLogin={() => setView({ name: "connexion" })}
        />
      );
    case "code-acces":
      return <CodeAcces api={api} onConnected={() => void enter()} onBack={() => setView({ name: "connexion" })} />;
    case "parcours":
      return <Parcours api={api} {...(view.only ? { only: view.only } : {})} onDone={() => void enter()} />;
    case "accueil":
      return (
        <Accueil
          me={view.me}
          onboarding={view.onboarding}
          onConfirmTaxes={() => setView({ name: "parcours", me: view.me, only: "TAXES" })}
          onSignature={() => setView({ name: "parcours", me: view.me, only: "SIGNATURE" })}
          onTeam={() => setView({ name: "equipe", me: view.me })}
          onLogout={() => void api.logout().finally(() => setView({ name: "connexion" }))}
        />
      );
    case "equipe":
      return <Equipe api={api} onBack={() => void enter()} />;
  }
}
