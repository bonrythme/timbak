import { createHash, createHmac } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebStream } from "node:stream/web";

/**
 * Seul point d'entrée vers le stockage objet (Scaleway, compatible S3) — T4.3 1a, ADR-047.
 * Signature v4 écrite à la main (aucun SDK) et vérifiée sur les exemples officiels AWS. Chemin « path-style » :
 * `<endpoint>/<compartiment>/<clé>`. Aucune clé, signature ni adresse signée n'apparaît dans une erreur.
 */
export interface S3Credentials {
  accessKey: string;
  secretKey: string;
  region: string;
}
export interface SignRequest {
  method: string;
  url: URL;
  /** En-têtes à signer en plus de `host`, `x-amz-content-sha256` et `x-amz-date` (noms en minuscules). */
  headers: Record<string, string>;
  payloadSha256: string;
}
export interface S3Object {
  key: string;
  lastModified: Date;
  size: number;
}
export interface S3 {
  put(key: string, file: string): Promise<void>;
  list(prefix: string): Promise<S3Object[]>;
  get(key: string, toFile: string): Promise<void>;
}

export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const FIVE_GB = 5 * 1024 ** 3;

/** Encodage RFC 3986 exigé par la signature (tout sauf A-Z a-z 0-9 - _ . ~). */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const amzDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data, "utf8").digest();

function canonical(req: SignRequest, now: Date): { text: string; signed: string } {
  const all: Record<string, string> = { ...req.headers, host: req.url.host, "x-amz-content-sha256": req.payloadSha256, "x-amz-date": amzDate(now) };
  const names = Object.keys(all)
    .map((n) => n.toLowerCase())
    .sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), v]));
  // Chemin : chaque segment décodé puis réencodé une fois (S3 n'encode pas deux fois).
  const path = req.url.pathname
    .split("/")
    .map((seg) => enc(decodeURIComponent(seg)))
    .join("/");
  const query = [...req.url.searchParams.entries()]
    .map(([k, v]) => [enc(k), enc(v)] as const)
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const headerLines = names.map((n) => `${n}:${String(lower[n]).trim().replace(/\s+/g, " ")}\n`).join("");
  const signed = names.join(";");
  return { text: [req.method, path || "/", query, headerLines, signed, req.payloadSha256].join("\n"), signed };
}

/** Empreinte de la requête canonique (ligne 4 de la chaîne à signer) : sert aux tests sur les exemples officiels. */
export const canonicalRequestHash = (req: SignRequest, now: Date) => sha256(canonical(req, now).text);

/** En-têtes à ajouter à la requête : `authorization`, `x-amz-date`, `x-amz-content-sha256`. */
export function signV4(req: SignRequest, cred: S3Credentials, now: Date): { authorization: string; "x-amz-date": string; "x-amz-content-sha256": string } {
  const date = amzDate(now);
  const day = date.slice(0, 8);
  const scope = `${day}/${cred.region}/s3/aws4_request`;
  const { text, signed } = canonical(req, now);
  const toSign = ["AWS4-HMAC-SHA256", date, scope, sha256(text)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${cred.secretKey}`, day), cred.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign, "utf8").digest("hex");
  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${cred.accessKey}/${scope},SignedHeaders=${signed},Signature=${signature}`,
    "x-amz-date": date,
    "x-amz-content-sha256": req.payloadSha256,
  };
}

/** Une seule lecture du fichier : SHA-256 (signature) et MD5 (Content-MD5, exigé par un compartiment verrouillé). */
async function fileHashes(file: string): Promise<{ sha256: string; md5: string }> {
  const sha = createHash("sha256");
  const md5 = createHash("md5");
  for await (const chunk of createReadStream(file)) {
    sha.update(chunk as Buffer);
    md5.update(chunk as Buffer);
  }
  return { sha256: sha.digest("hex"), md5: md5.digest("base64") };
}
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const tag = (s: string, name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(s)?.[1];

/** Délais par requête : une liste est courte ; un envoi ou une lecture de copie peut prendre longtemps (plusieurs Go). */
const LIST_TIMEOUT_MS = 2 * 60_000;
const TRANSFER_TIMEOUT_MS = 3 * 3_600_000;

export function createS3(o: S3Credentials & { endpoint: string; bucket: string; fetchFn?: typeof fetch; now?: () => Date; maxSingleUploadBytes?: number; requestTimeoutMs?: number }): S3 {
  const fetchFn = o.fetchFn ?? fetch;
  const now = o.now ?? (() => new Date());
  const max = o.maxSingleUploadBytes ?? FIVE_GB;
  const base = o.endpoint.replace(/\/+$/, "");
  const objectUrl = (key: string) => new URL(`${base}/${enc(o.bucket)}/${key.split("/").map(enc).join("/")}`);

  async function send(method: string, url: URL, payloadSha256: string, init: { body?: RequestInit["body"]; headers?: Record<string, string>; timeoutMs: number }, what: string) {
    const extra = init.headers ?? {};
    const signedHeaders = signV4({ method, url, headers: {}, payloadSha256 }, o, now());
    const signal = AbortSignal.timeout(o.requestTimeoutMs ?? init.timeoutMs);
    let res: Response;
    try {
      res = await fetchFn(url, { method, signal, headers: { ...extra, ...signedHeaders }, ...(init.body ? { body: init.body, duplex: "half" } : {}) } as RequestInit);
    } catch {
      throw new Error(`stockage : ${what} impossible (${signal.aborted ? "délai dépassé" : "réseau"})`);
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`stockage : ${what} refusé${what === "lecture" ? "e" : ""} (${res.status})`);
    }
    return res;
  }

  return {
    async put(key, file) {
      const { size } = await stat(file);
      if (size > max) throw new Error("stockage : fichier trop gros pour un seul envoi (prévoir l'envoi en plusieurs parties).");
      const digest = await fileHashes(file);
      const body = Readable.toWeb(createReadStream(file)) as unknown as RequestInit["body"];
      const res = await send("PUT", objectUrl(key), digest.sha256, { body, headers: { "content-length": String(size), "content-md5": digest.md5 }, timeoutMs: TRANSFER_TIMEOUT_MS }, "envoi");
      await res.body?.cancel();
    },
    async list(prefix) {
      const out: S3Object[] = [];
      let token: string | undefined;
      for (let page = 0; page < 10_000; page++) {
        const url = new URL(`${base}/${enc(o.bucket)}/`);
        url.searchParams.set("list-type", "2");
        url.searchParams.set("prefix", prefix);
        if (token) url.searchParams.set("continuation-token", token);
        const text = await (await send("GET", url, EMPTY_SHA256, { timeoutMs: LIST_TIMEOUT_MS }, "liste")).text();
        for (const m of text.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const c = m[1]!;
          const key = tag(c, "Key");
          const lastModified = new Date(tag(c, "LastModified") ?? "");
          const size = Number(tag(c, "Size"));
          // Une date ou une taille absente ne doit jamais devenir « 1970 » ou « 0 » en silence.
          if (!key || Number.isNaN(lastModified.getTime()) || !Number.isFinite(size)) throw new Error("stockage : liste illisible");
          out.push({ key: unxml(key), lastModified, size });
        }
        if (tag(text, "IsTruncated") !== "true") return out;
        token = unxml(tag(text, "NextContinuationToken") ?? "");
        if (!token) throw new Error("stockage : liste incomplète (jeton de suite absent)");
      }
      throw new Error("stockage : liste trop longue");
    },
    async get(key, toFile) {
      const res = await send("GET", objectUrl(key), EMPTY_SHA256, { timeoutMs: TRANSFER_TIMEOUT_MS }, "lecture");
      if (!res.body) throw new Error("stockage : lecture vide");
      await pipeline(Readable.fromWeb(res.body as unknown as NodeWebStream), createWriteStream(toFile, { mode: 0o600 }));
    },
  };
}
