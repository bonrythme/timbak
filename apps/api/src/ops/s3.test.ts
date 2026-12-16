import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalRequestHash, createS3, signV4 } from "./s3.js";
import { FAKE_S3_CRED, startFakeS3, type FakeS3 } from "./s3-fake.js";

/*
 * T4.3 1a (ADR-047) — signature S3 v4 écrite à la main (aucun SDK ajouté). Valeurs attendues recopiées le 16/12/2026
 * depuis la documentation officielle AWS « Signature Calculations for the Authorization Header: Transferring Payload
 * in a Single Chunk (AWS Signature Version 4) », section Examples (docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html).
 * La clé secrète d'exemple est celle publiée par AWS dans sa documentation (aucun secret réel).
 */
const DOC = { accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1" };
const WHEN = new Date("2013-05-24T00:00:00Z");
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("signV4 — exemples officiels AWS", () => {
  it("GET Object (avec Range)", () => {
    const req = { method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), headers: { range: "bytes=0-9" }, payloadSha256: EMPTY };
    expect(canonicalRequestHash(req, WHEN)).toBe("7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972");
    expect(signV4(req, DOC, WHEN).authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });
  it("PUT Object (caractère à encoder dans le nom)", () => {
    const req = {
      method: "PUT",
      url: new URL("https://examplebucket.s3.amazonaws.com/test$file.text"),
      headers: { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
      payloadSha256: "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
    };
    expect(canonicalRequestHash(req, WHEN)).toBe("9e0e90d9c76de8fa5b200d8c849cd5b8dc7a3be3951ddb7f6a76b4158342019d");
    expect(signV4(req, DOC, WHEN).authorization).toContain("Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });
  it("Get Bucket (List Objects) : paramètres triés", () => {
    const req = { method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J"), headers: {}, payloadSha256: EMPTY };
    expect(canonicalRequestHash(req, WHEN)).toBe("df57d21db20da04d7fa30298dd4488ba3a2b47ca3a489c74750e0f1e7df1b9b7");
    expect(signV4(req, DOC, WHEN).authorization).toContain("Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });
  it("GET Bucket Lifecycle : paramètre sans valeur", () => {
    const req = { method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/?lifecycle"), headers: {}, payloadSha256: EMPTY };
    expect(signV4(req, DOC, WHEN).authorization).toContain("Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543");
  });
});

describe("createS3 contre un faux stockage qui vérifie chaque signature", () => {
  let fake: FakeS3 | null = null;
  afterEach(async () => {
    await fake?.close();
    fake = null;
  });
  const dir = () => mkdtempSync(join(tmpdir(), "timbak-s3-"));
  const s3For = (f: FakeS3) => createS3({ endpoint: f.endpoint, bucket: "sauvegardes", ...FAKE_S3_CRED });

  it("envoie, liste sur plusieurs pages (jeton de suite avec + / =) et relit", async () => {
    fake = await startFakeS3("sauvegardes");
    fake.pageSize = 2;
    const s3 = s3For(fake);
    const d = dir();
    for (const n of ["a", "b", "c"]) {
      writeFileSync(join(d, n), `contenu ${n}`);
      await s3.put(`daily/2026-12-16/x+y ${n}.dump.age`, join(d, n));
    }
    await s3.put("autre/z", join(d, "a"));
    const list = await s3.list("daily/");
    expect(list.map((o) => o.key)).toEqual(["daily/2026-12-16/x+y a.dump.age", "daily/2026-12-16/x+y b.dump.age", "daily/2026-12-16/x+y c.dump.age"]);
    expect(list[0]!.size).toBe(9);
    expect(list[0]!.lastModified).toBeInstanceOf(Date);
    expect(fake.requests.filter((r) => r.url.includes("list-type=2"))).toHaveLength(2);
    await s3.get("daily/2026-12-16/x+y b.dump.age", join(d, "relu"));
    expect(readFileSync(join(d, "relu"), "utf8")).toBe("contenu b");
  });
  it("compartiment verrouillé (Object Lock) : chaque envoi porte Content-MD5 et le contenu reste intact", async () => {
    // AWS exige Content-MD5 (ou une somme de contrôle) pour un envoi vers un compartiment avec rétention ; Scaleway ne le dit pas : on l'envoie toujours.
    fake = await startFakeS3("sauvegardes");
    fake.objectLock = true;
    const d = dir();
    writeFileSync(join(d, "f"), "contenu verrouillé");
    await s3For(fake).put("daily/f", join(d, "f"));
    expect(fake.objects.get("daily/f")!.body.toString()).toBe("contenu verrouillé");
  });
  it("erreur : message sans clé secrète ni adresse signée", async () => {
    fake = await startFakeS3("sauvegardes");
    const s3 = createS3({ endpoint: fake.endpoint, bucket: "sauvegardes", ...FAKE_S3_CRED, secretKey: "mauvaise-cle-tres-secrete" });
    const d = dir();
    writeFileSync(join(d, "f"), "x");
    const err = await s3.put("daily/f", join(d, "f")).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err?.message).toMatch(/stockage : envoi refusé \(403\)/);
    expect(err?.message).not.toContain("mauvaise-cle");
    expect(err?.message).not.toContain("Signature=");
    const missing = await createS3({ endpoint: fake.endpoint, bucket: "sauvegardes", ...FAKE_S3_CRED }).get("absent", join(d, "g")).catch((e: Error) => e.message);
    expect(missing).toMatch(/stockage : lecture refusée \(404\)/);
  });
  it("stockage qui ne répond plus : erreur « délai dépassé » au lieu d'une tâche bloquée", async () => {
    fake = await startFakeS3("sauvegardes");
    fake.hang = true;
    const s3 = createS3({ endpoint: fake.endpoint, bucket: "sauvegardes", ...FAKE_S3_CRED, requestTimeoutMs: 200 });
    await expect(s3.list("daily/")).rejects.toThrow("stockage : liste impossible (délai dépassé)");
  });
  it("date d'un objet illisible : erreur plutôt qu'une date de 1970", async () => {
    fake = await startFakeS3("sauvegardes");
    const d = dir();
    writeFileSync(join(d, "f"), "x");
    await s3For(fake).put("daily/f", join(d, "f"));
    fake.objects.get("daily/f")!.lastModified = new Date(Number.NaN);
    await expect(s3For(fake).list("daily/")).rejects.toThrow("stockage : liste illisible");
  });
  it("refuse un fichier de plus de 5 Go en un seul envoi", async () => {
    fake = await startFakeS3("sauvegardes");
    const s3 = createS3({ endpoint: fake.endpoint, bucket: "sauvegardes", ...FAKE_S3_CRED, maxSingleUploadBytes: 4 });
    const d = dir();
    writeFileSync(join(d, "gros"), "12345");
    await expect(s3.put("daily/gros", join(d, "gros"))).rejects.toThrow("envoi en plusieurs parties");
    expect(fake.objects.size).toBe(0);
  });
});
