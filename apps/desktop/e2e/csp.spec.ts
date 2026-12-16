import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { apiOrigin, cspFor, devCspFor } from "../scripts/csp.mjs";
import { finishOnboardingViaApi, signupViaApi, watchErrors } from "./support.js";

/*
 * T4.3 1c (ADR-049) : règle de sécurité du contenu (CSP) de l'application Desktop. Ce fichier et les parcours
 * repris par playwright.csp.config.ts (PDF signé, lecteur vocal, photos, export comptable, facture reçue, Ctrl+K)
 * tournent sur l'application construite, servie avec la même règle : une violation = une erreur de console.
 */
const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8")) as { app: { security: { csp: string; devCsp: string } } };

test("tauri.conf.json porte la règle construite par scripts/csp.mjs (une seule source)", () => {
  expect(conf.app.security.csp).toBe(cspFor("http://localhost:3000"));
  expect(conf.app.security.devCsp).toBe(devCspFor("http://localhost:3000"));
  // Aucun 'unsafe-inline' ni 'unsafe-eval' en production ; les fichiers locaux du lecteur vocal sont permis.
  expect(conf.app.security.csp).not.toMatch(/unsafe-inline|'unsafe-eval'/);
  expect(conf.app.security.csp).toContain("media-src 'self' blob:");
  expect(cspFor("https://api.timbak.app/")).toContain("connect-src 'self' ipc: http://ipc.localhost https://api.timbak.app blob:");
  expect(() => apiOrigin("javascript:alert(1)")).toThrow();
});

test("l'application construite s'ouvre sous la règle, sans aucune violation", async ({ page, request }) => {
  const violations: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy/i.test(m.text())) violations.push(m.text());
  });
  const errors = watchErrors(page);
  const res = await page.goto("/");
  expect(res?.headers()["content-security-policy"]).toBe(cspFor("http://localhost:3000"));
  await signupViaApi(page, request, "Csp");
  await finishOnboardingViaApi(page, request);
  await expect(page.getByRole("navigation", { name: "Navigation principale" })).toBeVisible();
  // Police Inter embarquée (T4.4) chargée malgré font-src 'self'.
  const inter = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].filter((f) => f.family.replace(/"/g, "") === "Inter").map((f) => f.status);
  });
  expect(inter).toContain("loaded");
  expect(violations).toEqual([]);
  expect(errors).toEqual([]);
});
