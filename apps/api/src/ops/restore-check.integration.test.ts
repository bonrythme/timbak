import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { pgEnvFromUrl, pgSource, runBackup, type BackupManifest } from "./backup.js";
import { ADMIN_URL, ageKeys, opsEmail, pgBinDir } from "./ops-test-support.js";
import { runRestoreCheck, type RestoreDeps } from "./restore-check.js";
import { createS3 } from "./s3.js";
import { FAKE_S3_CRED, startFakeS3, type FakeS3 } from "./s3-fake.js";

/*
 * T4.3 1a (ADR-047) — restauration mensuelle sur la machine de contrôle : copie vérifiée avant déchiffrement,
 * rôles recréés, `pg_restore --exit-on-error` en flux, comptes comparés au manifeste, PostgreSQL éphémère toujours arrêté.
 */
const nicolas = ageKeys();
const test = ageKeys();
const stranger = ageKeys();
const BIN = pgBinDir();
const SUPERUSER = decodeURIComponent(new URL(ADMIN_URL).username);
const isRoot = process.getuid?.() === 0;

let fake: FakeS3 | null = null;
let produced: { objects: Map<string, { body: Buffer; lastModified: Date }>; manifest: BackupManifest } | null = null;

afterEach(async () => {
  await fake?.close();
  fake = null;
});
afterAll(async () => {
  await fake?.close();
});

/** Une vraie sauvegarde de la base locale (produite une fois, rejouée dans chaque S3 simulé). */
async function backupOnce() {
  if (produced) return produced;
  const f = await startFakeS3("sauvegardes");
  const source = pgSource(ADMIN_URL);
  try {
    const r = await runBackup({
      source,
      pgEnv: pgEnvFromUrl(ADMIN_URL),
      recipients: [nicolas.recipient, test.recipient],
      s3: createS3({ endpoint: f.endpoint, bucket: "sauvegardes", ...FAKE_S3_CRED }),
      email: opsEmail(),
      operatorEmail: "exploitant@exemple.fr",
      now: () => new Date("2026-12-01T02:30:00Z"),
      tmpDir: mkdtempSync(join(tmpdir(), "timbak-rc-b-")),
      isProduction: true,
    });
    expect(r).toBe("OK");
  } finally {
    await source.close();
  }
  const manifestKey = [...f.objects.keys()].find((k) => k.endsWith(".manifest.age"))!;
  const manifest = JSON.parse(execFileSync("age", ["-d", "-i", test.identityFile], { input: f.objects.get(manifestKey)!.body }).toString()) as BackupManifest;
  produced = { objects: new Map(f.objects), manifest };
  await f.close();
  return produced;
}

/**
 * Root ne peut pas lancer `initdb` : en local (bac à sable root), initdb et pg_ctl passent par `runuser postgres`
 * après avoir rendu le dossier de travail à postgres. Dans l'image `ops`, l'utilisateur est déjà postgres.
 */
function pgBins(tmp: string): NonNullable<RestoreDeps["bin"]> {
  if (!isRoot) return { initdb: join(BIN, "initdb"), pgCtl: join(BIN, "pg_ctl") };
  const dir = mkdtempSync(join(tmpdir(), "timbak-rc-bin-"));
  const wrap = (name: string) => {
    const f = join(dir, name);
    writeFileSync(f, `#!/bin/sh\nchown -R postgres:postgres '${tmp}'\nexec runuser -u postgres -- '${join(BIN, name)}' "$@"\n`);
    chmodSync(f, 0o755);
    return f;
  };
  return { initdb: wrap("initdb"), pgCtl: wrap("pg_ctl") };
}

async function setup(opts: Partial<RestoreDeps> & { tamper?: (objects: Map<string, { body: Buffer; lastModified: Date }>, manifestKey: string, dumpKey: string) => void } = {}) {
  const { tamper, ...o } = opts;
  const p = await backupOnce();
  fake = await startFakeS3("sauvegardes");
  for (const [k, v] of p.objects) fake.objects.set(k, { body: Buffer.from(v.body), lastModified: v.lastModified });
  const manifestKey = [...fake.objects.keys()].find((k) => k.endsWith(".manifest.age"))!;
  tamper?.(fake.objects, manifestKey, manifestKey.replace(".manifest.age", ".dump.age"));
  const email = opsEmail();
  const tmp = mkdtempSync(join(tmpdir(), "timbak-rc-"));
  const deps: RestoreDeps = {
    s3: createS3({ endpoint: fake.endpoint, bucket: "sauvegardes", ...FAKE_S3_CRED }),
    identityFile: test.identityFile,
    email,
    operatorEmail: "exploitant@exemple.fr",
    tmpDir: tmp,
    now: () => new Date("2026-12-01T04:00:00Z"),
    superuser: SUPERUSER,
    bin: pgBins(tmp),
    ...o,
  };
  return { deps, email, tmp, manifest: p.manifest };
}

const encrypt = (recipient: string, text: string) => execFileSync("age", ["-r", recipient], { input: text });
/** Aucun PostgreSQL éphémère encore lancé sur ce dossier (lecture de /proc : pas besoin de pgrep, absent de l'image ops). */
const noServerLeft = (tmp: string) =>
  readdirSync("/proc")
    .filter((d) => /^\d+$/.test(d))
    .every((pid) => {
      try {
        const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
        return !(cmd.includes("postgres") && cmd.includes(tmp));
      } catch {
        return true; // processus terminé entre-temps
      }
    });

describe("runRestoreCheck", () => {
  it("restaure la dernière sauvegarde : comptes égaux au manifeste, email OK avec la taille, tout est arrêté et effacé", async () => {
    const { deps, email, tmp, manifest } = await setup();
    // Reste d'un arrêt brutal : vidé au démarrage.
    mkdirSync(join(tmp, "controle-ancien"));
    writeFileSync(join(tmp, "controle-ancien", "base.dump"), "reste");
    expect(await runRestoreCheck(deps)).toBe("OK");
    expect(email.sentEmails).toHaveLength(1);
    const sent = email.sentEmails[0]!;
    expect(sent.subject).toBe("Restauration Timbak : OK");
    expect(sent.to).toBe("exploitant@exemple.fr");
    expect(sent.text).toContain("01/12/2026");
    expect(sent.text).toContain(`Entreprises : ${manifest.counts.organizations}`);
    expect(sent.text).toContain(`Règles de séparation des entreprises : ${manifest.counts.policies}`);
    expect(sent.text).toMatch(/Taille de la base restaurée : [\d\s ]+ Mo/);
    expect(sent.text).not.toContain("5 Go");
    expect(readdirSync(tmp)).toEqual([]);
    expect(noServerLeft(tmp)).toBe(true);
  }, 120_000);

  it("au-delà de 5 Go : la phrase sur le passage des fichiers au stockage S3", async () => {
    const { deps, email } = await setup({ sizeThresholdBytes: 1 });
    expect(await runRestoreCheck(deps)).toBe("OK");
    expect(email.sentEmails[0]!.text).toContain("Au-delà de 5 Go, prévoir le passage des fichiers au stockage S3.");
  }, 120_000);

  it("manifeste trafiqué (un compte + 1) → KO, PostgreSQL arrêté", async () => {
    const { deps, email, tmp } = await setup({
      tamper: (objects, manifestKey) => {
        const m = JSON.parse(execFileSync("age", ["-d", "-i", test.identityFile], { input: objects.get(manifestKey)!.body }).toString()) as BackupManifest;
        m.counts.invoices += 1;
        objects.set(manifestKey, { body: encrypt(test.recipient, JSON.stringify(m)), lastModified: objects.get(manifestKey)!.lastModified });
      },
    });
    expect(await runRestoreCheck(deps)).toBe("KO");
    expect(email.sentEmails[0]!.subject).toBe("Restauration Timbak : échec");
    expect(email.sentEmails[0]!.text).toContain("comptes");
    expect(email.sentEmails[0]!.text).toContain("factures");
    expect(readdirSync(tmp)).toEqual([]);
    expect(noServerLeft(tmp)).toBe(true);
  }, 120_000);

  it("fichier altéré (empreinte différente du manifeste) → KO avant tout déchiffrement de la copie", async () => {
    const ageCalls: string[][] = [];
    const spyDir = mkdtempSync(join(tmpdir(), "timbak-rc-spy-"));
    const spy = join(spyDir, "age");
    const log = join(spyDir, "appels.txt");
    writeFileSync(spy, `#!/bin/sh\necho "$@" >> '${log}'\nexec age "$@"\n`);
    chmodSync(spy, 0o755);
    const { deps, email, tmp } = await setup({
      tamper: (objects, _m, dumpKey) => {
        const body = Buffer.from(objects.get(dumpKey)!.body);
        body[body.length - 10] = body[body.length - 10]! ^ 0xff;
        objects.set(dumpKey, { body, lastModified: objects.get(dumpKey)!.lastModified });
      },
    });
    deps.bin = { ...deps.bin, age: spy };
    expect(await runRestoreCheck(deps)).toBe("KO");
    expect(email.sentEmails[0]!.text).toContain("empreinte");
    const calls = existsSync(log) ? execFileSync("cat", [log]).toString().trim().split("\n") : [];
    for (const c of calls) ageCalls.push(c.split(" "));
    // Un seul déchiffrement : le manifeste. La copie altérée n'est jamais passée à age.
    expect(ageCalls).toHaveLength(1);
    expect(ageCalls[0]!.join(" ")).toContain("manifeste.age");
    expect(readdirSync(tmp)).toEqual([]);
  }, 120_000);

  it("taille différente du manifeste → KO", async () => {
    const { deps, email } = await setup({
      tamper: (objects, _m, dumpKey) => {
        const o = objects.get(dumpKey)!;
        objects.set(dumpKey, { body: Buffer.concat([o.body, Buffer.from("x")]), lastModified: o.lastModified });
      },
    });
    expect(await runRestoreCheck(deps)).toBe("KO");
    expect(email.sentEmails[0]!.text).toContain("empreinte");
  }, 120_000);

  it("mauvaise clé → KO", async () => {
    const { deps, email, tmp } = await setup({ identityFile: stranger.identityFile });
    expect(await runRestoreCheck(deps)).toBe("KO");
    expect(email.sentEmails[0]!.text).toContain("manifeste");
    expect(readdirSync(tmp)).toEqual([]);
  }, 120_000);

  it("rôles non recréés → la restauration échoue : KO, PostgreSQL arrêté", async () => {
    const empty = join(mkdtempSync(join(tmpdir(), "timbak-rc-roles-")), "roles.sql");
    writeFileSync(empty, "-- aucun rôle\n");
    const { deps, email, tmp } = await setup({ rolesSqlFile: empty });
    expect(await runRestoreCheck(deps)).toBe("KO");
    expect(email.sentEmails[0]!.text).toContain("restauration");
    expect(readdirSync(tmp)).toEqual([]);
    expect(noServerLeft(tmp)).toBe(true);
  }, 120_000);

  it("pg_restore introuvable : age arrêté, KO « restauration » (jamais bloqué), PostgreSQL arrêté", async () => {
    const { deps, email, tmp } = await setup();
    deps.bin = { ...deps.bin, pgRestore: "/inexistant/pg_restore" };
    expect(await runRestoreCheck(deps)).toBe("KO");
    expect(email.sentEmails[0]!.text).toContain("restauration");
    expect(readdirSync(tmp)).toEqual([]);
    expect(noServerLeft(tmp)).toBe(true);
  }, 60_000);

  it("manifeste avec une date illisible → KO avec email (jamais une sortie sans alerte)", async () => {
    const { deps, email } = await setup({
      tamper: (objects, manifestKey) => {
        const m = JSON.parse(execFileSync("age", ["-d", "-i", test.identityFile], { input: objects.get(manifestKey)!.body }).toString()) as BackupManifest;
        m.createdAt = "pas une date";
        objects.set(manifestKey, { body: encrypt(test.recipient, JSON.stringify(m)), lastModified: objects.get(manifestKey)!.lastModified });
      },
    });
    expect(await runRestoreCheck(deps)).toBe("KO");
    expect(email.sentEmails[0]!.text).toContain("manifeste");
  }, 60_000);

  it("aucune sauvegarde complète (fichier sans manifeste) → KO", async () => {
    const { deps, email } = await setup({ tamper: (objects, manifestKey) => objects.delete(manifestKey) });
    expect(await runRestoreCheck(deps)).toBe("KO");
    expect(email.sentEmails[0]!.text).toContain("Aucune sauvegarde complète");
  }, 120_000);

  it("email d'échec qui ne part pas → erreur (la tâche sort en 1)", async () => {
    const { deps } = await setup({ identityFile: stranger.identityFile, email: opsEmail(true) });
    await expect(runRestoreCheck(deps)).rejects.toThrow(/email d'exploitation non parti/);
  }, 120_000);
});
