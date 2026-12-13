import type { Me } from "@timbak/shared";
import { useEffect, useMemo, useState } from "react";
import { createApiClient, type TokenStorage } from "./api/client.js";
import { Accueil } from "./screens/Accueil.js";
import { CodeAcces } from "./screens/CodeAcces.js";
import { Connexion } from "./screens/Connexion.js";
import { Equipe } from "./screens/Equipe.js";
import { Inscription } from "./screens/Inscription.js";

type View =
  | { name: "chargement" }
  | { name: "connexion"; email?: string; codeSent?: boolean }
  | { name: "inscription" }
  | { name: "code-acces" }
  | { name: "accueil"; me: Me }
  | { name: "equipe"; me: Me };

export interface AppProps {
  apiUrl: string;
  storage?: TokenStorage;
}

/** Navigation simple par état (pas de routeur en T0.2). */
export function App({ apiUrl, storage }: AppProps) {
  const api = useMemo(() => createApiClient(apiUrl, storage ?? window.localStorage), [apiUrl, storage]);
  const [view, setView] = useState<View>({ name: "chargement" });

  async function enter() {
    try {
      setView({ name: "accueil", me: await api.me() });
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
    case "accueil":
      return (
        <Accueil
          me={view.me}
          onTeam={() => setView({ name: "equipe", me: view.me })}
          onLogout={() => void api.logout().finally(() => setView({ name: "connexion" }))}
        />
      );
    case "equipe":
      return <Equipe api={api} onBack={() => setView({ name: "accueil", me: view.me })} />;
  }
}
