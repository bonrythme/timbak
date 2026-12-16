import { request as httpsRequest, type RequestOptions } from "node:https";
import type { IncomingMessage } from "node:http";
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";

/*
 * Lecture d'un agenda par son adresse privée (T4.1, ADR-044), seul module qui sort vers un agenda. Garde
 * anti-détournement (exigence 1 de Nicolas) : https et port 443 seulement, liste fermée d'hôtes, résolution DNS faite
 * ici puis chaque adresse vérifiée (privées, locales, métadonnées, réservées refusées), connexion sur l'adresse
 * vérifiée (aucun second DNS), certificat vérifié sur le nom de l'hôte (SNI gardé), 2 redirections au plus chacune
 * revérifiée, 10 s au total, 5 Mo au plus. Rien n'est journalisé ici : l'adresse contient un secret.
 */

export type CalendarKind = "GOOGLE" | "OUTLOOK";
export type FetchIcsError = "INJOIGNABLE" | "TROP_GROS" | "PAS_UN_AGENDA" | "ADRESSE_REFUSEE" | "TROP_LENT";

/** Hôtes autorisés (liste fermée, V1). */
export const CALENDAR_HOSTS: Readonly<Record<string, CalendarKind>> = Object.freeze({
  "calendar.google.com": "GOOGLE",
  "outlook.office365.com": "OUTLOOK",
  "outlook.live.com": "OUTLOOK",
});

export const ICS_MAX_BYTES = 5 * 1024 * 1024;
export const ICS_TIMEOUT_MS = 10_000;
export const ICS_MAX_REDIRECTS = 2;
const MAX_URL = 2048;

/** Adresses jamais jointes : privées, locales, de lien local (dont 169.254.169.254), réservées, multidiffusion. */
const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  BLOCKED.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  BLOCKED.addSubnet(net, prefix, "ipv6");

/** Adresse refusée ? Une adresse IPv6 qui recopie une adresse IPv4 (`::ffff:10.0.0.1`) est jugée comme celle-ci. */
export function isBlockedAddress(address: string): boolean {
  const v = isIP(address);
  if (v === 4) return BLOCKED.check(address, "ipv4");
  if (v !== 6) return true;
  let canon: string;
  try {
    canon = new URL(`http://[${address}]`).hostname.slice(1, -1);
  } catch {
    return true;
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canon);
  if (mapped) {
    const hi = parseInt(mapped[1]!, 16);
    const lo = parseInt(mapped[2]!, 16);
    return BLOCKED.check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, "ipv4");
  }
  // Seules les adresses publiques (2000::/3) passent : toute autre forme (IPv4 recopiée autrement, plages réservées) est refusée.
  const first = parseInt(canon.split(":")[0] || "0", 16);
  if (!(first >= 0x2000 && first <= 0x3fff)) return true;
  return BLOCKED.check(canon, "ipv6");
}

export interface FetchIcsOptions {
  /** Hôtes autorisés (tests seulement : la production garde `CALENDAR_HOSTS`). */
  hosts?: Readonly<Record<string, CalendarKind>>;
  /** Port attendu (443 ; tests seulement). */
  port?: number;
}

/** Adresse collée par le dirigeant → adresse https vérifiée et genre de l'agenda, ou refus. */
export function normalizeCalendarUrl(raw: string, o: FetchIcsOptions = {}): { url: URL; kind: CalendarKind } | { error: "ADRESSE_REFUSEE" } {
  const text = raw.trim().replace(/^webcals?:\/\//i, "https://");
  if (text.length === 0 || text.length > MAX_URL || /[\s\u0000-\u001f\u007f]/.test(text)) return { error: "ADRESSE_REFUSEE" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: "ADRESSE_REFUSEE" };
  }
  const hosts = o.hosts ?? CALENDAR_HOSTS;
  const port = o.port ?? 443;
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return { error: "ADRESSE_REFUSEE" };
  if ((url.port === "" ? 443 : Number(url.port)) !== port) return { error: "ADRESSE_REFUSEE" };
  const kind = Object.hasOwn(hosts, url.hostname) ? hosts[url.hostname] : undefined;
  if (!kind) return { error: "ADRESSE_REFUSEE" };
  url.hash = "";
  return { url, kind };
}

export interface FetchIcsDeps extends FetchIcsOptions {
  /** Résolution DNS (toutes les adresses). Par défaut : celle du système. */
  resolve?: (host: string) => Promise<string[]>;
  /** Requête https (tests : vérifier les options envoyées). Par défaut : `node:https`. */
  request?: (options: RequestOptions, onResponse: (res: IncomingMessage) => void) => { on(event: "error", cb: (e: Error) => void): unknown; end(): void; destroy(e?: Error): void };
  /** Autorités de certification en plus (tests seulement). */
  ca?: string | Buffer;
  timeoutMs?: number;
  maxBytes?: number;
}

const systemResolve = async (host: string) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

type Step = { ok: true; status: number; location: string | null; body: string } | { ok: false; error: FetchIcsError };

/** Lit l'agenda. Jamais d'exception : un code court en cas d'échec. */
export async function fetchIcs(start: URL, deps: FetchIcsDeps = {}): Promise<{ ok: true; text: string } | { ok: false; error: FetchIcsError }> {
  const deadline = Date.now() + (deps.timeoutMs ?? ICS_TIMEOUT_MS);
  let url = start;
  for (let hop = 0; hop <= ICS_MAX_REDIRECTS; hop++) {
    const checked = normalizeCalendarUrl(url.href, deps);
    if ("error" in checked) return { ok: false, error: "ADRESSE_REFUSEE" };
    url = checked.url;
    let addresses: string[];
    try {
      addresses = await withDeadline((deps.resolve ?? systemResolve)(url.hostname), deadline);
    } catch (e) {
      return { ok: false, error: e === TIMEOUT ? "TROP_LENT" : "INJOIGNABLE" };
    }
    if (addresses.length === 0) return { ok: false, error: "INJOIGNABLE" };
    // Toutes les adresses sont vérifiées : une seule adresse interne suffit à refuser.
    if (addresses.some(isBlockedAddress)) return { ok: false, error: "ADRESSE_REFUSEE" };
    // Chaque adresse vérifiée est essayée à son tour tant que le délai total n'est pas dépassé.
    let step: Step = { ok: false, error: "INJOIGNABLE" };
    for (const address of addresses) {
      step = await once(url, address, deps, deadline);
      if (step.ok || step.error !== "INJOIGNABLE" || Date.now() >= deadline) break;
    }
    if (!step.ok) return step;
    if ([301, 302, 303, 307, 308].includes(step.status)) {
      if (!step.location || hop === ICS_MAX_REDIRECTS) return { ok: false, error: "ADRESSE_REFUSEE" };
      try {
        url = new URL(step.location, url);
      } catch {
        return { ok: false, error: "ADRESSE_REFUSEE" };
      }
      continue;
    }
    if (step.status !== 200) return { ok: false, error: "INJOIGNABLE" };
    const text = step.body.replace(/^﻿/, "");
    if (!/^\s*BEGIN:VCALENDAR/i.test(text)) return { ok: false, error: "PAS_UN_AGENDA" };
    return { ok: true, text };
  }
  return { ok: false, error: "ADRESSE_REFUSEE" };
}

const TIMEOUT = Symbol("timeout");

function withDeadline<T>(p: Promise<T>, deadline: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(TIMEOUT), Math.max(0, deadline - Date.now()));
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** Une requête sur l'adresse vérifiée ; le nom de l'hôte reste celui de l'adresse (SNI et certificat vérifiés dessus). */
function once(url: URL, address: string, deps: FetchIcsDeps, deadline: number): Promise<Step> {
  const maxBytes = deps.maxBytes ?? ICS_MAX_BYTES;
  const family = isIP(address);
  const pinned: LookupFunction = (_host, options, cb) => {
    if ((options as { all?: boolean }).all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address, family }]);
    else cb(null, address, family);
  };
  const options: RequestOptions = {
    protocol: "https:",
    hostname: url.hostname,
    port: url.port === "" ? 443 : Number(url.port),
    path: url.pathname + url.search,
    method: "GET",
    headers: { accept: "text/calendar, text/plain;q=0.5", "user-agent": "Timbak-Agenda/1" },
    lookup: pinned,
    servername: url.hostname,
    rejectUnauthorized: true,
    ...(deps.ca ? { ca: deps.ca } : {}),
    agent: false,
  };
  const send = deps.request ?? ((o: RequestOptions, cb: (res: IncomingMessage) => void) => httpsRequest(o, cb));
  return new Promise<Step>((resolve) => {
    let settled = false;
    const finish = (s: Step) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(s);
    };
    const req = send(options, (res) => {
      const status = res.statusCode ?? 0;
      if (status !== 200) {
        res.resume();
        finish({ ok: true, status, location: typeof res.headers.location === "string" ? res.headers.location : null, body: "" });
        req.destroy();
        return;
      }
      const declared = Number(res.headers["content-length"] ?? "0");
      if (declared > maxBytes) {
        finish({ ok: false, error: "TROP_GROS" });
        req.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) {
          finish({ ok: false, error: "TROP_GROS" });
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      res.on("end", () => finish({ ok: true, status, location: null, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", () => finish({ ok: false, error: "INJOIGNABLE" }));
    });
    const timer = setTimeout(() => {
      finish({ ok: false, error: "TROP_LENT" });
      req.destroy();
    }, Math.max(0, deadline - Date.now()));
    req.on("error", () => finish({ ok: false, error: "INJOIGNABLE" }));
    req.end();
  });
}
