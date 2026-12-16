import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, finishOnboardingViaApi, signedQuoteViaApi, signupViaApi, watchErrors } from "./support.js";

/* T4.3 1c (ADR-049) : les heures suivent le fuseau de l'entreprise, pas le réglage de l'ordinateur. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T4.3-1c";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });
const hhmm = (iso: string, timeZone: string) => new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));

// L'ordinateur est réglé sur Paris : l'écran doit pourtant montrer l'heure de La Réunion.
test.use({ timezoneId: "Europe/Paris" });

test("entreprise à La Réunion, ordinateur à Paris : la remontée du salarié s'affiche à l'heure de La Réunion", async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Fuseau");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  const q = await signedQuoteViaApi(page, request, { clientEmail: null }); // confirme d'abord la Métropole
  // Puis l'entreprise confirme La Réunion : c'est la dernière confirmation qui compte.
  const answers = { territory: "REUNION", isMicro: true, microActivity: "VENTE", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2025-03-01", chargesVat: "YES", declarationPeriod: "TRIMESTRIELLE", secondMicroActivity: null };
  const preview = await (await request.post(`${API}/company/tax-settings/preview`, { headers, data: answers })).json();
  expect((await request.post(`${API}/company/tax-settings`, { headers, data: { answers, rates: preview.rates } })).ok()).toBe(true);
  expect(((await (await request.get(`${API}/me`, { headers })).json()) as { organization: { timeZone: string } }).organization.timeZone).toBe("Indian/Reunion");

  expect((await request.post(`${API}/quotes/${q.id}/accept`, { headers })).ok()).toBe(true);
  const field = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Karim" } })).json()) as { userId: string; code: string };
  const fieldToken = ((await (await request.post(`${API}/auth/pair`, { data: { code: field.code } })).json()) as { token: string }).token;
  const draft = (await (await request.get(`${API}/quotes/${q.id}/mission-draft`, { headers })).json()) as Record<string, unknown>;
  const missionId = ((await (await request.post(`${API}/missions`, { headers, data: { ...draft, assignees: [field.userId] } })).json()) as { id: string }).id;
  const photo = Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 400;
      c.height = 300;
      c.getContext("2d")!.fillRect(0, 0, 400, 300);
      return c.toDataURL("image/jpeg", 0.8).split(",")[1]!;
    }),
    "base64",
  );
  const capturedAt = new Date(Date.now() - 60_000).toISOString();
  const sent = await request.post(`${API}/missions/${missionId}/reports`, { headers: { authorization: `Bearer ${fieldToken}`, "content-type": "image/jpeg", "x-report-id": crypto.randomUUID(), "x-captured-at": capturedAt }, data: photo });
  expect(sent.status()).toBe(201);

  await page.reload();
  await page.getByRole("button", { name: "Mes chantiers" }).click();
  await page.getByRole("button", { name: /Mme Payet/ }).click();
  const feed = page.getByRole("region", { name: "Remontées" });
  await expect(feed.getByRole("img", { name: "Photo de Karim" })).toBeVisible();
  const reunion = hhmm(capturedAt, "Indian/Reunion");
  expect(reunion).not.toBe(hhmm(capturedAt, "Europe/Paris"));
  await expect(feed.getByText(reunion, { exact: true })).toBeVisible();
  await expect(feed.getByText(hhmm(capturedAt, "Europe/Paris"), { exact: true })).toHaveCount(0);
  await shot(page, "fuseau-01-remontee-heure-reunion");
  expect(errors).toEqual([]);
});
