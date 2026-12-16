import { describe, expect, it } from "vitest";
import { emailText } from "./email-text.js";

describe("emailText", () => {
  it("texte brut d'abord ; lignes de transfert gardées", () => {
    const text = "Bonjour\r\n\r\n\r\n\r\n---------- Message transféré ---------\r\nDe : Mme Payet <payet@exemple.fr>\r\n> Il me faut 3 radiateurs";
    expect(emailText({ text, html: "<p>autre</p>" })).toBe("Bonjour\n\n---------- Message transféré ---------\nDe : Mme Payet <payet@exemple.fr>\n> Il me faut 3 radiateurs");
  });
  it("HTML seul : scripts, styles et balises retirés, entités décodées, aucun HTML rendu", () => {
    const html = '<html><head><style>p{color:red}</style><script>alert(1)</script></head><body><p>Pose de 6&nbsp;m&sup2; &amp; plinthes</p><div>Prix &lt;b&gt;?</div><img src="x" onerror="alert(2)"><br>Merci &#233;&#x00E9;</body></html>';
    const t = emailText({ html });
    expect(t).not.toMatch(/alert|<script|<p>|onerror|color:red/);
    expect(t).toContain("Pose de 6 m&sup2; & plinthes");
    expect(t).toContain("Prix <b>?");
    expect(t).toContain("Merci éé");
  });
  it("coupé à 20 000 caractères, jamais au milieu d'un émoji ; vide → chaîne vide", () => {
    const t = emailText({ text: "😀".repeat(30_000) });
    expect(Array.from(t)).toHaveLength(20_000);
    expect(t.endsWith("😀")).toBe(true);
    expect(emailText({})).toBe("");
    expect(emailText({ text: "   ", html: "<p>Bonjour</p>" })).toBe("Bonjour");
  });
});
