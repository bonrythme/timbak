import { describe, expect, it } from "vitest";
import { pdfSafeText } from "./pdf-text.js";

describe("pdfSafeText", () => {
  it("garde les accents français, €, œ, guillemets", () => expect(pdfSafeText("Élagage « œuvre » 12 € — çà")).toBe("Élagage « œuvre » 12 € — çà"));
  it("remplace ce que la police ne sait pas écrire", () => {
    expect(pdfSafeText("ŝ")).toBe("?");
    expect(pdfSafeText("Pose 🔧 ok")).toBe("Pose ? ok");
  });
  it("normalise les espaces et retire les caractères de contrôle", () => expect(pdfSafeText(" a\tb\n\u0007c ")).toBe("a b c"));
  it("recompose les lettres accentuées décomposées", () => expect(pdfSafeText("é")).toBe("é"));
});
