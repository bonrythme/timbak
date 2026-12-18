import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import { App, createCachedTokenStorage, requestPersistentStorage, storageWithin, TOKEN_KEY, type TokenStorage } from "@timbak/ui";
import "@timbak/ui/index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// Adresse de l'API (VITE_API_URL), locale par défaut en développement.
const apiUrl = import.meta.env["VITE_API_URL"] ?? "http://localhost:3000";
const root = document.getElementById("root");
if (!root) throw new Error("Élément #root introuvable");

/**
 * T4.3 1c (ADR-049) : sur le téléphone, le jeton de session est gardé par l'application (Preferences), pas par la vue
 * web que le système peut vider. Dans un navigateur (développement, tests), rien ne change.
 */
async function tokenStorage(): Promise<TokenStorage> {
  if (!Capacitor.isNativePlatform()) return window.localStorage;
  const storage = await createCachedTokenStorage(
    {
      get: async () => (await Preferences.get({ key: TOKEN_KEY })).value,
      set: (value) => Preferences.set({ key: TOKEN_KEY, value }),
      remove: () => Preferences.remove({ key: TOKEN_KEY }),
    },
    window.localStorage,
  );
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void storage.retry();
  });
  return storage;
}

void requestPersistentStorage();
// Jamais d'écran noir : lecture native en panne ou muette plus de 3 s → stockage de la vue web (relecture Fable P1).
void storageWithin(tokenStorage(), () => window.localStorage, 3000).then((storage) =>
  createRoot(root).render(
    <StrictMode>
      <App apiUrl={apiUrl} storage={storage} canDownload={false} appVersion={import.meta.env["VITE_APP_VERSION"]} />
    </StrictMode>,
  ),
);
