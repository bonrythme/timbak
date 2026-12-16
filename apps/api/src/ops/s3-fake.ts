import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { signV4 } from "./s3.js";

/**
 * Faux stockage S3 pour les tests (T4.3 1a) : il recalcule la signature de chaque requête à partir de ce qu'il
 * reçoit vraiment (adresse et en-têtes) et répond 403 si elle diffère. Objets gardés en mémoire.
 */
export interface FakeS3 {
  endpoint: string;
  objects: Map<string, { body: Buffer; lastModified: Date }>;
  requests: { method: string; url: string }[];
  /** Taille de page de la liste (pour essayer la suite). */
  pageSize: number;
  /** Comme un compartiment avec rétention : un envoi sans Content-MD5 est refusé. */
  objectLock: boolean;
  /** Ne répond plus (stockage figé). */
  hang: boolean;
  close(): Promise<void>;
}

const CRED = { accessKey: "SCWTESTACCESS", secretKey: "secret-de-test-uniquement", region: "fr-par" };
export const FAKE_S3_CRED = CRED;

const body = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => resolve(Buffer.concat(parts)));
  });
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function startFakeS3(bucket: string, now: () => Date = () => new Date()): Promise<FakeS3> {
  const objects = new Map<string, { body: Buffer; lastModified: Date }>();
  const requests: { method: string; url: string }[] = [];
  const state = { pageSize: 1000, objectLock: false, hang: false };
  const server: Server = createServer(async (req, res) => {
    const data = await body(req);
    requests.push({ method: req.method ?? "", url: req.url ?? "" });
    if (state.hang) return; // aucune réponse : le client doit abandonner seul
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const auth = String(req.headers.authorization ?? "");
    const signed = /SignedHeaders=([^,]+)/.exec(auth)?.[1]?.split(";") ?? [];
    const headers: Record<string, string> = {};
    for (const h of signed) if (h !== "host") headers[h] = String(req.headers[h] ?? "");
    const date = String(req.headers["x-amz-date"] ?? "");
    const when = new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`);
    const payload = String(req.headers["x-amz-content-sha256"] ?? "");
    const expected = signV4({ method: req.method ?? "", url, headers, payloadSha256: payload }, CRED, when).authorization;
    if (expected !== auth) {
      res.writeHead(403).end("<Error><Code>SignatureDoesNotMatch</Code></Error>");
      return;
    }
    const path = decodeURIComponent(url.pathname);
    if (!path.startsWith(`/${bucket}`)) {
      res.writeHead(404).end();
      return;
    }
    const key = path.slice(bucket.length + 2);
    if (req.method === "PUT") {
      if (createHash("sha256").update(data).digest("hex") !== payload) {
        res.writeHead(400).end("<Error><Code>XAmzContentSHA256Mismatch</Code></Error>");
        return;
      }
      const md5 = req.headers["content-md5"];
      if (state.objectLock && !md5) {
        res.writeHead(400).end("<Error><Code>InvalidRequest</Code><Message>Content-MD5 required</Message></Error>");
        return;
      }
      if (md5 && createHash("md5").update(data).digest("base64") !== md5) {
        res.writeHead(400).end("<Error><Code>BadDigest</Code></Error>");
        return;
      }
      objects.set(key, { body: data, lastModified: now() });
      res.writeHead(200).end();
      return;
    }
    if (req.method === "GET" && key === "" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = Number(url.searchParams.get("continuation-token")?.replace(/^tok\+\/=/, "") ?? 0);
      const page = all.slice(start, start + state.pageSize);
      const more = start + state.pageSize < all.length;
      const contents = page
        .map((k) => `<Contents><Key>${xml(k)}</Key><LastModified>${Number.isNaN(objects.get(k)!.lastModified.getTime()) ? "pas-une-date" : objects.get(k)!.lastModified.toISOString()}</LastModified><Size>${objects.get(k)!.body.length}</Size></Contents>`)
        .join("");
      res.writeHead(200, { "content-type": "application/xml" }).end(
        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><IsTruncated>${more}</IsTruncated>${contents}${more ? `<NextContinuationToken>tok+/=${start + state.pageSize}</NextContinuationToken>` : ""}</ListBucketResult>`,
      );
      return;
    }
    if (req.method === "GET") {
      const o = objects.get(key);
      if (!o) {
        res.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>");
        return;
      }
      res.writeHead(200, { "content-length": o.body.length }).end(o.body);
      return;
    }
    res.writeHead(405).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    requests,
    get pageSize() {
      return state.pageSize;
    },
    set pageSize(n: number) {
      state.pageSize = n;
    },
    get hang() {
      return state.hang;
    },
    set hang(v: boolean) {
      state.hang = v;
    },
    get objectLock() {
      return state.objectLock;
    },
    set objectLock(v: boolean) {
      state.objectLock = v;
    },
    close: () =>
      new Promise((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
}
