import { readFileSync } from "node:fs";
import { createServer, request as httpsRequest, type RequestOptions, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fetchIcs, isBlockedAddress, normalizeCalendarUrl, type FetchIcsDeps } from "./fetch-ics.js";

/*
 * Garde anti-détournement de la lecture d'agenda (T4.1, exigence 1 et ajustement 3 de Nicolas). Un vrai serveur TLS
 * local, avec une autorité de test, prouve que le certificat est vérifié sur le nom de l'agenda (SNI gardé) même
 * quand la connexion part vers l'adresse déjà vérifiée.
 */
const tls = (f: string) => readFileSync(new URL(`./fixtures/tls/${f}`, import.meta.url));
const CA = tls("ca.pem");
const ICS = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";
const PUBLIC = "142.250.74.46";

type Route = (path: string, res: import("node:http").ServerResponse) => void;
let route: Route = (_p, res) => res.end(ICS);
const seenNames: (string | undefined)[] = [];
let good: Server;
let wrong: Server;
let goodPort = 0;
let wrongPort = 0;

function serve(name: string): Promise<[Server, number]> {
  const s = createServer({ key: tls(`${name}.key`), cert: tls(`${name}.pem`) }, (req, res) => {
    seenNames.push((req.socket as import("node:tls").TLSSocket).servername || undefined);
    route(req.url ?? "/", res);
  });
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok([s, (s.address() as AddressInfo).port])));
}

beforeAll(async () => {
  [good, goodPort] = await serve("calendar.google.com");
  [wrong, wrongPort] = await serve("evil.example");
});
afterAll(() => {
  good.close();
  wrong.close();
});

const HOSTS = { "calendar.google.com": "GOOGLE", "outlook.live.com": "OUTLOOK", "redirige.example": "GOOGLE" } as const;
/** Le test envoie la connexion vers le serveur local ; tout le reste (nom, SNI, certificat) est celui de la vraie requête. */
function deps(port: number, over: Partial<FetchIcsDeps> = {}): FetchIcsDeps & { sent: RequestOptions[] } {
  const sent: RequestOptions[] = [];
  return {
    sent,
    hosts: HOSTS,
    port: goodPort,
    ca: CA,
    resolve: async () => [PUBLIC],
    request: (o, cb) => {
      sent.push(o);
      const loopback = (_h: string, opts: { all?: boolean }, done: (e: null, a: unknown, f?: number) => void) =>
        opts.all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4);
      return httpsRequest({ ...o, port, lookup: loopback as unknown as RequestOptions["lookup"] }, cb);
    },
    ...over,
  };
}
const url = (path = "/calendar/ical/x/private-abc/basic.ics", port = goodPort) => new URL(`https://calendar.google.com:${port}${path}`);

describe("adresse de l'agenda", () => {
  it("https, port 443, sans identifiants, hôtes de la liste seulement ; webcal réécrit", () => {
    const g = normalizeCalendarUrl("webcal://calendar.google.com/calendar/ical/a%40b/private-x/basic.ics");
    expect("url" in g && [g.url.protocol, g.kind]).toEqual(["https:", "GOOGLE"]);
    const o = normalizeCalendarUrl(" https://outlook.office365.com/owa/calendar/x/y/calendar.ics ");
    expect("kind" in o && o.kind).toBe("OUTLOOK");
    for (const bad of [
      "http://calendar.google.com/x.ics",
      "https://calendar.google.com:8443/x.ics",
      "https://user:pass@calendar.google.com/x.ics",
      "https://evil.com/x.ics",
      "https://calendar.google.com.evil.com/x.ics",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/x.ics",
      "ftp://calendar.google.com/x.ics",
      "javascript:alert(1)",
      "https://calendar.google.com/a b.ics",
      "",
      `https://calendar.google.com/${"a".repeat(2100)}`,
    ])
      expect({ bad, r: normalizeCalendarUrl(bad) }).toEqual({ bad, r: { error: "ADRESSE_REFUSEE" } });
  });

  it("adresses internes refusées, adresses publiques permises", () => {
    for (const a of ["127.0.0.1", "169.254.169.254", "10.0.0.5", "172.16.3.4", "192.168.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "::ffff:192.168.0.1", "::ffff:10.0.0.1", "::ffff:a00:1", "fd00::1", "fe80::1", "64:ff9b::a00:1", "2002:a00:1::1", "::ffff:0:10.0.0.5", "::ffff:0:a00:5", "::a00:5", "4000::1", "pas-une-ip"])
      expect({ a, blocked: isBlockedAddress(a) }).toEqual({ a, blocked: true });
    for (const a of [PUBLIC, "2a00:1450:4007:80e::200e", "::ffff:142.250.74.46"]) expect({ a, blocked: isBlockedAddress(a) }).toEqual({ a, blocked: false });
  });
});

describe("lecture de l'agenda", () => {
  it("lit l'agenda : certificat vérifié sur le nom, SNI gardé, connexion sur l'adresse vérifiée, un seul DNS", async () => {
    route = (_p, res) => res.end(`﻿${ICS}`);
    const resolve = vi.fn(async () => [PUBLIC]);
    const d = deps(goodPort, { resolve });
    seenNames.length = 0;
    expect(await fetchIcs(url(), d)).toEqual({ ok: true, text: ICS });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(seenNames).toEqual(["calendar.google.com"]);
    const o = d.sent[0]!;
    expect({ hostname: o.hostname, servername: o.servername, rejectUnauthorized: o.rejectUnauthorized }).toEqual({ hostname: "calendar.google.com", servername: "calendar.google.com", rejectUnauthorized: true });
    // La fonction de résolution imposée à la connexion rend l'adresse vérifiée, sans nouvelle requête DNS.
    const got = await new Promise<string>((ok) => (o.lookup as (h: string, opts: object, cb: (e: null, a: string) => void) => void)("calendar.google.com", {}, (_e, a) => ok(a)));
    expect(got).toBe(PUBLIC);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("certificat d'une autorité inconnue, ou d'un autre nom : refusé", async () => {
    route = (_p, res) => res.end(ICS);
    const noCa = deps(goodPort);
    delete noCa.ca;
    expect(await fetchIcs(url(), noCa)).toEqual({ ok: false, error: "INJOIGNABLE" });
    expect(await fetchIcs(url("/x.ics"), deps(wrongPort))).toEqual({ ok: false, error: "INJOIGNABLE" });
  });

  it("plusieurs adresses publiques : la suivante est essayée si la première ne répond pas", async () => {
    route = (_p, res) => res.end(ICS);
    const DEAD = "142.250.74.47";
    const base = deps(goodPort, { resolve: async () => [DEAD, PUBLIC] });
    const tried: string[] = [];
    const d = deps(goodPort, {
      resolve: async () => [DEAD, PUBLIC],
      request: (o, cb) => {
        let pinned = "";
        (o.lookup as (h: string, opts: object, cb: (e: null, a: string) => void) => void)("calendar.google.com", {}, (_e, a) => (pinned = a));
        tried.push(pinned);
        // L'adresse « morte » part vers un port fermé : connexion refusée.
        return pinned === DEAD ? httpsRequest({ ...o, port: 1, lookup: ((_h: string, opts: { all?: boolean }, done: (e: null, a: unknown, f?: number) => void) => (opts.all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4))) as unknown as RequestOptions["lookup"] }, cb) : base.request!(o, cb);
      },
    });
    expect(await fetchIcs(url(), d)).toEqual({ ok: true, text: ICS });
    expect(tried).toEqual([DEAD, PUBLIC]);
  });

  it("DNS qui répond une adresse interne : refus, aucune connexion", async () => {
    for (const ip of ["127.0.0.1", "169.254.169.254", "10.0.0.5", "::ffff:192.168.0.1"]) {
      const d = deps(goodPort, { resolve: async () => [PUBLIC, ip] });
      expect(await fetchIcs(url(), d)).toEqual({ ok: false, error: "ADRESSE_REFUSEE" });
      expect(d.sent).toHaveLength(0);
    }
  });

  it("redirections : 2 au plus, chacune revérifiée (https, hôte, adresses)", async () => {
    const hop = (to: string) => (_p: string, res: import("node:http").ServerResponse) => {
      res.statusCode = 302;
      res.setHeader("location", to);
      res.end();
    };
    route = (p, res) => (p === "/fin" ? res.end(ICS) : p === "/r1" ? hop("/r2")(p, res) : p === "/r2" ? hop("/fin")(p, res) : p === "/r3" ? hop("/r1")(p, res) : res.end(ICS));
    expect(await fetchIcs(url("/r1"), deps(goodPort))).toEqual({ ok: true, text: ICS });
    expect(await fetchIcs(url("/r3"), deps(goodPort))).toEqual({ ok: false, error: "ADRESSE_REFUSEE" });
    for (const to of [`http://calendar.google.com:${goodPort}/fin`, `https://evil.com:${goodPort}/fin`, "https://169.254.169.254/latest/meta-data", `https://calendar.google.com:9999/fin`]) {
      route = hop(to);
      expect({ to, r: await fetchIcs(url("/x"), deps(goodPort)) }).toEqual({ to, r: { ok: false, error: "ADRESSE_REFUSEE" } });
    }
    // Redirection vers un hôte de la liste dont le DNS répond une adresse de métadonnées.
    route = hop(`https://redirige.example:${goodPort}/fin`);
    const d = deps(goodPort, { resolve: async (h) => (h === "redirige.example" ? ["169.254.169.254"] : [PUBLIC]) });
    expect(await fetchIcs(url("/x"), d)).toEqual({ ok: false, error: "ADRESSE_REFUSEE" });
    expect(d.sent).toHaveLength(1);
  });

  it("6 Mo : coupé (taille annoncée ou non) ; trop lent : abandon ; pas un agenda : refus", async () => {
    const big = Buffer.alloc(6 * 1024 * 1024, 65);
    route = (_p, res) => {
      res.setHeader("content-length", String(big.length));
      res.end(big);
    };
    expect(await fetchIcs(url(), deps(goodPort))).toEqual({ ok: false, error: "TROP_GROS" });
    route = (_p, res) => {
      res.write("BEGIN:VCALENDAR\r\n");
      res.end(big);
    };
    expect(await fetchIcs(url(), deps(goodPort))).toEqual({ ok: false, error: "TROP_GROS" });
    route = (_p, res) => setTimeout(() => res.end(ICS), 1_000);
    expect(await fetchIcs(url(), deps(goodPort, { timeoutMs: 200 }))).toEqual({ ok: false, error: "TROP_LENT" });
    route = (_p, res) => res.end("<html>Connexion</html>");
    expect(await fetchIcs(url(), deps(goodPort))).toEqual({ ok: false, error: "PAS_UN_AGENDA" });
    route = (_p, res) => {
      res.statusCode = 404;
      res.end();
    };
    expect(await fetchIcs(url(), deps(goodPort))).toEqual({ ok: false, error: "INJOIGNABLE" });
    expect(await fetchIcs(url(), deps(goodPort, { resolve: async () => [] }))).toEqual({ ok: false, error: "INJOIGNABLE" });
    expect(await fetchIcs(url(), deps(goodPort, { resolve: () => new Promise((ok) => setTimeout(() => ok([PUBLIC]), 1_000)), timeoutMs: 100 }))).toEqual({ ok: false, error: "TROP_LENT" });
  });
});
