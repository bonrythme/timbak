import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { API, checkReadable, folderWithLink, watchErrors } from "./support.js";

/*
 * T3.3 étape 2 (PR 2a) — page de dépôt du client sur téléphone : sans compte, photo réduite sur l'appareil (moins de
 * 3 Mo et 1 600 px reçus depuis une photo de 2 000 × 1 500), cibles ≥ 48 px, texte ≥ 16 px, contraste ≥ 4,5:1,
 * en-têtes de la page, aucun hôte extérieur, aucune erreur de console.
 */
const CAPTURES = process.env["CAPTURES_DIR"] ?? "test-results/T3.3-etape2a";
mkdirSync(CAPTURES, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: `${CAPTURES}/${name}.png`, fullPage: true });

/** Contraste minimal du texte visible sur son fond. */
async function textContrast(page: Page): Promise<number> {
  return page.evaluate(() => {
    const lum = (rgb: string) => {
      const [r, g, b] = rgb.match(/\d+/g)!.slice(0, 3).map(Number).map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const bgOf = (el: Element | null): string => {
      for (let e = el; e; e = e.parentElement) {
        const c = getComputedStyle(e).backgroundColor;
        if (c && !c.includes("rgba(0, 0, 0, 0)") && c !== "transparent") return c;
      }
      return getComputedStyle(document.documentElement).backgroundColor || "rgb(255, 255, 255)";
    };
    const els = [...document.querySelectorAll("main *")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && [...e.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "");
    });
    return Math.min(
      ...els.map((e) => {
        const a = lum(getComputedStyle(e).color);
        const b = lum(bgOf(e));
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      }),
    );
  });
}

/** Largeur et hauteur d'un JPEG (premier segment SOF). */
function jpegSize(b: Buffer): { w: number; h: number } {
  for (let i = 2; i < b.length - 9; ) {
    const marker = b[i + 1]!;
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  throw new Error("pas de taille");
}

test("page de dépôt sur téléphone : photo réduite avant l'envoi, lisible, rien d'extérieur", async ({ page, request }) => {
  const { headers, folderId, url } = await folderWithLink(request);
  const errors = watchErrors(page);
  const hosts = new Set<string>();
  page.on("request", (r) => /^https?:/.test(r.url()) && hosts.add(new URL(r.url()).host));

  const res = await page.goto(url);
  expect(res?.headers()["x-robots-tag"]).toMatch(/noindex/);
  expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(res?.headers()["content-security-policy"]).toContain("default-src 'none'");
  await expect(page.getByRole("heading", { name: "Dossier : Aide à la rénovation" })).toBeVisible();
  await expect(page.getByText("Il reste 2 pièces à déposer.")).toBeVisible();

  // Photo de 2 000 × 1 500 (bien plus lourde que ce qui part) : le téléphone la réduit à 1 600 px.
  const big = Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 2000;
      c.height = 1500;
      const g = c.getContext("2d")!;
      for (let i = 0; i < 300; i++) {
        g.fillStyle = `hsl(${(i * 37) % 360} 60% 50%)`;
        g.fillRect((i * 97) % 2000, (i * 53) % 1500, 120, 90);
      }
      return c.toDataURL("image/jpeg", 1).split(",")[1]!;
    }),
    "base64",
  );
  const card = page.locator("li").filter({ has: page.getByRole("heading", { name: "Photo avant travaux" }) });
  const chooser = page.waitForEvent("filechooser");
  await card.getByRole("button", { name: "Prendre une photo" }).click();
  await (await chooser).setFiles({ name: "IMG_0001.jpg", mimeType: "image/jpeg", buffer: big });
  await expect(page.getByText(/^Merci, c'est reçu\./)).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText("Reçue");
  await expect(card).toContainText("1 fichier reçu");

  expect(await checkReadable(page)).toEqual({ smallButtons: [], smallText: [] });
  expect(await textContrast(page)).toBeGreaterThanOrEqual(4.5);
  await shot(page, "mobile-05-depot");

  // Reçu par le serveur : moins de 3 Mo, 1 600 px de côté au plus.
  const folder = (await (await request.get(`${API}/folders/${folderId}`, { headers })).json()) as { pieces: { label: string; files: { id: string; byteSize: number; mime: string }[] }[] };
  const file = folder.pieces.find((p) => p.label === "Photo avant travaux")!.files[0]!;
  expect(file.mime).toBe("image/jpeg");
  expect(file.byteSize).toBeLessThan(3 * 1024 * 1024);
  const bytes = Buffer.from(await (await request.get(`${API}/folders/${folderId}/files/${file.id}`, { headers })).body());
  expect(Math.max(...Object.values(jpegSize(bytes)))).toBeLessThanOrEqual(1600);
  expect(bytes.length).toBeLessThan(big.length);

  expect([...hosts]).toEqual(["localhost:3000"]);
  expect(errors).toEqual([]);
});
