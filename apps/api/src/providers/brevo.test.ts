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

describe("module Brevo : email d'une action validée (aucun appel réel)", () => {
  const msg = { to: "client@exemple.fr", toName: "Garage Hoarau", subject: "Votre devis", text: "Bonjour,\n<script>alert(1)</script> & co", fromName: "Menuiserie Payet", replyTo: "paul@exemple.fr" };

  it("envoie exactement le destinataire, l'objet et le texte ; version HTML échappée", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 201 }));
    const res = await createBrevoSender({ apiKey: KEY, from: "no-reply@timbak.fr", fetchFn }).sendEmail(msg);
    expect(res).toEqual({ ok: true });
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.to).toEqual([{ email: "client@exemple.fr", name: "Garage Hoarau" }]);
    expect(body.sender).toEqual({ email: "no-reply@timbak.fr", name: "Menuiserie Payet" });
    expect(body.replyTo).toEqual({ email: "paul@exemple.fr" });
    expect(body.subject).toBe("Votre devis");
    expect(body.textContent).toBe(msg.text);
    expect(body.htmlContent).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co");
    expect(body.htmlContent).toContain("Bonjour,<br>");
    expect(body.htmlContent).not.toContain("<script>");
  });

  it("pièce jointe : nom exact et contenu en base64 (T2.2 étape 2) ; sans pièce jointe, aucune clé attachment", async () => {
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0xff, 0x00]);
    const fetchFn = vi.fn(async () => new Response("{}", { status: 201 }));
    await createBrevoSender({ apiKey: KEY, from: "no-reply@timbak.fr", fetchFn }).sendEmail({ ...msg, attachments: [{ name: "Devis-D-2026-0001.pdf", content: pdf }] });
    const body = JSON.parse(String((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.attachment).toEqual([{ name: "Devis-D-2026-0001.pdf", content: Buffer.from(pdf).toString("base64") }]);
    await createBrevoSender({ apiKey: KEY, from: "no-reply@timbak.fr", fetchFn }).sendEmail(msg);
    const body2 = JSON.parse(String((fetchFn.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    expect(body2).not.toHaveProperty("attachment");
  });

  it("400 → REFUSE ; 401 → ERREUR ; 500 ou panne réseau → INCERTAIN (le message a pu partir) ; rien du fournisseur n'est renvoyé", async () => {
    const reply = (status: number) => vi.fn(async () => new Response(JSON.stringify({ message: `secret ${KEY}` }), { status }));
    const send = (fetchFn: typeof fetch) => createBrevoSender({ apiKey: KEY, from: "a@b.fr", fetchFn }).sendEmail(msg);
    expect(await send(reply(400))).toEqual({ ok: false, outcome: "REFUSE" });
    expect(await send(reply(401))).toEqual({ ok: false, outcome: "ERREUR" });
    expect(await send(reply(500))).toEqual({ ok: false, outcome: "INCERTAIN" });
    expect(await send(reply(503))).toEqual({ ok: false, outcome: "INCERTAIN" });
    expect(await send(vi.fn(async () => Promise.reject(new Error(`réseau ${KEY}`))))).toEqual({ ok: false, outcome: "INCERTAIN" });
  });
});
