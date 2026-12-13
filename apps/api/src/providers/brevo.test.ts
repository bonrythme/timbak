import { describe, expect, it, vi } from "vitest";
import { createBrevoSender } from "./brevo.js";

const KEY = "cle-de-test-ne-doit-jamais-apparaitre";

describe("module Brevo (aucun appel réel)", () => {
  it("envoie le code au bon destinataire, avec la clé dans l'en-tête", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ messageId: "<x>" }), { status: 201 }));
    await createBrevoSender({ apiKey: KEY, from: "no-reply@timbak.fr", fetchFn }).sendLoginCode("paul@exemple.fr", "123456");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("api-key")).toBe(KEY);
    expect(headers.get("content-type")).toBe("application/json");
    const body = JSON.parse(String(init.body));
    expect(body.to).toEqual([{ email: "paul@exemple.fr" }]);
    expect(body.sender).toEqual({ email: "no-reply@timbak.fr", name: "Timbak" });
    expect(body.subject).toBe("Votre code Timbak");
    expect(body.textContent).toBe(
      "Votre code de connexion Timbak : 123456. Il est valable 10 minutes. Si vous n'avez rien demandé, ignorez ce message.",
    );
  });

  it("une erreur Brevo ne répète ni la clé ni le code", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ code: "unauthorized", message: `bad ${KEY}` }), { status: 400 }));
    const err = await createBrevoSender({ apiKey: KEY, from: "a@b.fr", fetchFn })
      .sendLoginCode("paul@exemple.fr", "654321")
      .then(() => new Error("aucune erreur"), (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("400");
    expect(err.message).not.toContain(KEY);
    expect(err.message).not.toContain("654321");
  });
});
