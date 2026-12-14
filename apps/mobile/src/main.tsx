import { App } from "@timbak/ui";
import "@timbak/ui/index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// Adresse de l'API (VITE_API_URL), locale par défaut en développement.
const apiUrl = import.meta.env["VITE_API_URL"] ?? "http://localhost:3000";
const root = document.getElementById("root");
if (!root) throw new Error("Élément #root introuvable");

createRoot(root).render(
  <StrictMode>
    <App apiUrl={apiUrl} canDownload={false} />
  </StrictMode>,
);
