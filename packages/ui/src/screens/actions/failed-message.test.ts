import { describe, expect, it } from "vitest";
import { failedMessage } from "./failed-message.js";

describe("message d'une action qui n'a pas abouti", () => {
  it("refus ou erreur : le message dit clairement que rien n'est parti", () => {
    expect(failedMessage("REFUSE")).toBe("Pas parti : adresse ou contenu refusé par le service d'envoi.");
    expect(failedMessage("ERREUR")).toBe("Pas parti : l'envoi n'a pas pu se faire.");
    expect(failedMessage(null)).toBe("Pas parti : l'envoi n'a pas pu se faire.");
  });

  it("envoi non confirmé : ne jamais dire « Pas parti », le message a pu partir", () => {
    const text = failedMessage("INCERTAIN");
    expect(text).toBe("Envoi non confirmé : vérifiez avant de renvoyer.");
    expect(text).not.toContain("Pas parti");
  });
});
