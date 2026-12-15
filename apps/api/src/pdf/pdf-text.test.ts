import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { pdfTexts } from "./pdf-text.test-helper.js";

describe("lecture des textes d'un PDF dans les tests", () => {
  it("un flux compressé qui finit par l'octet 0x0D est lu entier (cause du test instable, revue Fable I4)", () => {
    // Cherche un contenu dont la version compressée finit par « \r » : la lecture le prenait pour la fin de ligne.
    let buf: Buffer | null = null;
    let text = "";
    for (let n = 0; n < 100_000 && !buf; n++) {
      text = `Décembre 2026 ${n}`;
      const hex = Buffer.from(text, "latin1").toString("hex");
      const z = deflateSync(Buffer.from(`BT <${hex}> Tj ET`, "latin1"));
      if (z[z.length - 1] === 0x0d) buf = z;
    }
    expect(buf).not.toBeNull();
    const pdf = Buffer.concat([Buffer.from("1 0 obj\n<< >>\nstream\n", "latin1"), buf!, Buffer.from("\nendstream\nendobj\n", "latin1")]);
    expect(pdfTexts(pdf)).toEqual([text]);
  });
});
