import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownerDb, seedOrg } from "@timbak/db/testing";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { pgEnvFromUrl, pgSource, runBackup, type BackupDeps, type BackupManifest, type BackupSource } from "./backup.js";
import { ADMIN_URL, ageKeys, opsEmail } from "./ops-test-support.js";
import { createS3 } from "./s3.js";
import { FAKE_S3_CRED, startFakeS3, type FakeS3 } from "./s3-fake.js";

/* T4.3 1a (ADR-047) — sauvegarde de nuit : même instantané, chiffrée pour deux clés, manifeste en dernier, jamais silencieuse. */
const owner = ownerDb();
let fake: FakeS3 | null = null;
afterEach(async () => {
  await fake?.close();
  fake = null;
});
afterAll(async () => {
  await owner.close();
});

const nicolas = ageKeys();
const test = ageKeys();
const decrypt = (identity: string, data: Buffer) => execFileSync("age", ["-d", "-i", identity], { input: data, maxBuffer: 1024 ** 3 });

async function setup(o: Partial<BackupDeps> = {}) {
  fake = await startFakeS3("sauvegardes");
  const email = (o.email as ReturnType<typeof opsEmail> | undefined) ?? opsEmail();
  const tmp = mkdtempSync(join(tmpdir(), "timbak-backup-"));
  const deps: BackupDeps = {
    source: pgSource(ADMIN_URL),
    pgEnv: pgEnvFromUrl(ADMIN_URL),
    recipients: [nicolas.recipient, test.recipient],
    s3: createS3({ endpoint: fake.endpoint, bucket: "sauvegardes", ...FAKE_S3_CRED }),
    email,
    operatorEmail: "exploitant@exemple.fr",
    now: () => new Date("2026-12-16T02:30:00Z"),
    tmpDir: tmp,
    isProduction: true,
    ...o,
  };
  return { deps, email, tmp, fake };
}

describe("runBackup", () => {
  it("copie complète : déchiffrable par les deux clés, lisible par pg_restore, comptes du même instantané", async () => {
    let inserted = "";
    const { deps, email, tmp, fake: f } = await setup({
      afterSnapshot: async () => {
        // Écrite APRÈS l'export de l'instantané : ni dans le manifeste, ni dans la copie.
        inserted = (await seedOrg(owner, `apres-instantane-${Date.now()}`)).orgId;
      },
    });
    const before = (await owner.db.execute(`SELECT count(*)::int AS n FROM organizations` as never)) as unknown as { n: number }[];
    expect(await runBackup(deps)).toBe("OK");
    await deps.source.close();
    const keys = [...f.objects.keys()].sort();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^daily\/2026-12-16\/20261216T023000Z-[0-9a-f]{6}\.dump\.age$/);
    expect(keys[1]).toBe(keys[0]!.replace(".dump.age", ".manifest.age"));
    // Le manifeste part en dernier.
    const puts = f.requests.filter((r) => r.method === "PUT").map((r) => r.url);
    expect(puts[1]).toContain("manifest");
    const manifest = JSON.parse(decrypt(test.identityFile, f.objects.get(keys[1]!)!.body).toString()) as BackupManifest;
    expect(JSON.parse(decrypt(nicolas.identityFile, f.objects.get(keys[1]!)!.body).toString())).toEqual(manifest);
    expect(manifest.counts.organizations).toBe(before[0]!.n);
    expect(manifest.counts.policies).toBeGreaterThan(50);
    expect(manifest.counts.privateFunctions).toBeGreaterThan(5);
    const dump = decrypt(test.identityFile, f.objects.get(keys[0]!)!.body);
    expect(manifest.dumpBytes).toBe(f.objects.get(keys[0]!)!.body.length);
    const dumpFile = join(tmp, "copie.dump");
    writeFileSync(dumpFile, dump);
    const list = execFileSync("pg_restore", ["--list", dumpFile], { maxBuffer: 1024 ** 3 }).toString();
    expect(list).toContain("TABLE DATA public organizations");
    // La ligne écrite après l'instantané n'est pas dans la copie.
    const data = execFileSync("pg_restore", ["-f", "-", "--data-only", "-t", "organizations", dumpFile], { maxBuffer: 1024 ** 3 }).toString();
    expect(inserted).not.toBe("");
    expect(data).not.toContain(inserted);
    expect(email.sentEmails).toEqual([]);
    expect(readdirSync(tmp).filter((n) => n.startsWith("sauvegarde-"))).toEqual([]);
  }, 60_000);

  it("pg_dump en échec : rien n'est envoyé, email d'échec, KO, dossier temporaire effacé", async () => {
    const { deps, email, tmp, fake: f } = await setup({ bin: { pgDump: "/bin/false" } });
    expect(await runBackup(deps)).toBe("KO");
    await deps.source.close();
    expect(f.objects.size).toBe(0);
    expect(email.sentEmails).toHaveLength(1);
    expect(email.sentEmails[0]!.subject).toBe("Sauvegarde Timbak : échec");
    expect(email.sentEmails[0]!.text).toContain("copie de la base");
    expect(email.sentEmails[0]!.text).not.toMatch(/postgres:\/\/|timbak:timbak/);
    expect(readdirSync(tmp)).toEqual([]);
  }, 60_000);

  it("chiffrement arrêté avant la fin : pg_dump n'attend pas indéfiniment, KO « chiffrement »", async () => {
    // age qui sort tout de suite sans lire : avant, pg_dump restait bloqué sur un tuyau plein.
    const dir = mkdtempSync(join(tmpdir(), "timbak-age-ko-"));
    const ageKo = join(dir, "age");
    writeFileSync(ageKo, "#!/bin/sh\nexit 1\n");
    chmodSync(ageKo, 0o755);
    const { deps, email, tmp, fake: f } = await setup({ bin: { age: ageKo } });
    expect(await runBackup(deps)).toBe("KO");
    await deps.source.close();
    expect(f.objects.size).toBe(0);
    expect(email.sentEmails[0]!.text).toContain("chiffrement");
    expect(readdirSync(tmp)).toEqual([]);
  }, 30_000);

  it("age introuvable : pg_dump arrêté, KO « chiffrement » (jamais bloqué)", async () => {
    const { deps, email, tmp, fake: f } = await setup({ bin: { age: "/inexistant/age" } });
    expect(await runBackup(deps)).toBe("KO");
    await deps.source.close();
    expect(f.objects.size).toBe(0);
    expect(email.sentEmails[0]!.text).toContain("chiffrement");
    expect(readdirSync(tmp)).toEqual([]);
  }, 30_000);

  it("reste d'une sauvegarde tuée (délai de Coolify) : effacé au passage suivant, rien d'autre n'est touché", async () => {
    const { deps, tmp } = await setup();
    mkdirSync(join(tmp, "sauvegarde-ancienne"));
    writeFileSync(join(tmp, "sauvegarde-ancienne", "base.dump.age"), "reste");
    writeFileSync(join(tmp, "autre-fichier"), "à garder");
    expect(await runBackup(deps)).toBe("OK");
    await deps.source.close();
    expect(readdirSync(tmp)).toEqual(["autre-fichier"]);
  }, 60_000);

  it("production et aucune entreprise dans la copie : KO et email", async () => {
    const empty: BackupSource = {
      withSnapshot: (fn) => fn({ id: "00000003-00000002-1", counts: { organizations: 0, invoices: 0, audit_logs: 0, policies: 0, privateFunctions: 0 } }),
      close: async () => {},
    };
    const { deps, email, fake: f } = await setup({ source: empty, bin: { pgDump: "/bin/echo" } });
    expect(await runBackup(deps)).toBe("KO");
    expect(f.objects.size).toBe(0);
    expect(email.sentEmails[0]!.text).toContain("contrôle");
  });

  it("l'alerte qui ne part pas fait échouer la tâche (jamais de silence)", async () => {
    const { deps } = await setup({ bin: { pgDump: "/bin/false" }, email: opsEmail(true) });
    await expect(runBackup(deps)).rejects.toThrow("email d'exploitation non parti");
    await deps.source.close();
  });

  it("l'adresse de la base n'est jamais un argument de pg_dump", async () => {
    const spy = join(mkdtempSync(join(tmpdir(), "timbak-spy-")), "pg_dump");
    const argsFile = `${spy}.args`;
    writeFileSync(spy, `#!/bin/sh\necho "$@" > ${argsFile}\necho "\${PGHOST:+hote}" >> ${argsFile}\n`, { mode: 0o755 });
    const { deps } = await setup({ bin: { pgDump: spy } });
    expect(await runBackup(deps)).toBe("OK");
    await deps.source.close();
    const args = execFileSync("cat", [argsFile]).toString();
    expect(args).toMatch(/^-Fc --snapshot=\S+ --no-password\nhote\n$/);
  });

  it("stockage qui refuse l'envoi : KO et email qui le dit", async () => {
    const { deps, email } = await setup();
    deps.s3 = createS3({ endpoint: fake!.endpoint, bucket: "sauvegardes", ...FAKE_S3_CRED, secretKey: "mauvaise" });
    expect(await runBackup(deps)).toBe("KO");
    await deps.source.close();
    expect(email.sentEmails[0]!.text).toContain("stockage : envoi refusé (403)");
  }, 60_000);
});
