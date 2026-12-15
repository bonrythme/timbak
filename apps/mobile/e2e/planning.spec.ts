import { mkdirSync } from "node:fs";
import { expect, test, type BrowserContextOptions, type Page } from "@playwright/test";
import { API, checkReadable, finishOnboardingViaApi, FORBIDDEN_WORDS, ownAddress, signupViaApi, watchErrors } from "./support.js";

/* T4.1 étape 1 — téléphone : la semaine en lignes (un jour par ligne) ; le salarié voit le jour et l'heure sur sa carte. */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T4.1";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });
// Téléphone réglé à l'heure de Paris, comme l'entreprise (métropole) : l'heure affichée est celle du téléphone.
test.use({ timezoneId: "Europe/Paris" });

function tomorrowInParis(): string {
  const d = new Date(Date.now() + 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

test("semaine en lignes sur le téléphone, puis carte du salarié « Jour · 8 h 30 »", async ({ page, request, browser }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await signupViaApi(page, request, "Paul");
  await finishOnboardingViaApi(page, request);
  const headers = { authorization: `Bearer ${await page.evaluate(() => window.localStorage.getItem("timbak.session"))}` };
  await request.put(`${API}/company/trade-pack`, { headers, data: { tradePack: "CHANTIER" } });
  const settings = { rules: { bufferMinutes: 30, noticeDays: 0, parallelJobs: 1, defaultDurationMinutes: 60, breakStart: null, breakEnd: null }, workDays: ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"], workHours: { start: "08:00", end: "18:00" } };
  expect((await request.put(`${API}/planning/settings`, { headers, data: settings })).ok()).toBe(true);
  const karim = (await (await request.post(`${API}/team/field-users`, { headers, data: { displayName: "Karim" } })).json()) as { userId: string; code: string };
  const day = tomorrowInParis();
  const m = await request.post(`${API}/missions`, { headers, data: { title: "Salle de bain Martin", steps: [], assignees: [karim.userId], scheduledOn: day, startTime: "08:30", durationMinutes: 90 } });
  expect(m.status()).toBe(201);
  await page.reload();

  await page.getByRole("button", { name: "Mon planning" }).click();
  await expect(page.getByRole("heading", { name: "Mon planning" })).toBeVisible();
  const days = page.getByRole("list", { name: "Semaine" }).locator(":scope > li");
  await expect(days).toHaveCount(7);
  const a = (await days.nth(0).boundingBox())!;
  const b = (await days.nth(1).boundingBox())!;
  expect(b.y).toBeGreaterThan(a.y + a.height - 1);
  expect(Math.abs(a.x - b.x)).toBeLessThan(2);
  if (!(await page.getByText("Salle de bain Martin").isVisible().catch(() => false))) await page.getByRole("button", { name: "Semaine suivante →" }).click();
  await expect(page.getByRole("button", { name: /8 h 30.*10 h 00.*Salle de bain Martin/ })).toBeVisible();
  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await page.locator("main").innerText()).not.toMatch(FORBIDDEN_WORDS);
  await shot(page, "mobile-01-semaine");
  expect(errors).toEqual([]);

  // Salarié : sa mission seule ouverte directement, jour et heure sur la carte, rien du planning.
  const ctx = await browser.newContext({ ...(test.info().project.use as BrowserContextOptions), timezoneId: "Europe/Paris" });
  const fieldPage = await ctx.newPage();
  const fieldErrors = watchErrors(fieldPage);
  await ownAddress(fieldPage);
  await fieldPage.goto("/");
  await fieldPage.getByRole("button", { name: "Je suis salarié : j'ai un code d'accès" }).click();
  await fieldPage.getByLabel("Code d'accès").fill(karim.code);
  await fieldPage.getByRole("button", { name: "Me connecter" }).click();
  await expect(fieldPage.getByRole("heading", { name: "Salle de bain Martin" })).toBeVisible();
  await expect(fieldPage.getByText(/^[A-Z][a-z]+ \d+(er)? · 8 h 30$/)).toBeVisible();
  await expect(fieldPage.getByText("Mon planning")).toHaveCount(0);
  await shot(fieldPage, "mobile-02-terrain");
  expect(fieldErrors).toEqual([]);
  await ctx.close();
});
