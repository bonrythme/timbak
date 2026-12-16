import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { createDb } from "@timbak/db";
import { sql } from "drizzle-orm";
import type { EmailSender } from "../providers/email.js";
import type { S3 } from "./s3.js";

/**
 * Sauvegarde de nuit (T4.3 1a, ADR-047), lancée sur le VPS par `timbak-ops backup` à 03:30 (heure de Paris).
 * `pg_dump` et les comptes du manifeste lisent le MÊME instantané ; la copie est chiffrée en flux par `age` pour
 * deux destinataires (Nicolas, et la clé de test de la machine de contrôle) : rien en clair sur le disque.
 * Le fichier part d'abord, le manifeste en dernier : une sauvegarde sans manifeste ne compte jamais.
 */
export interface BackupCounts {
  organizations: number;
  invoices: number;
  audit_logs: number;
  /** Lignes de `pg_policies` : prouve que la protection par entreprise est dans la copie. */
  policies: number;
  /** Fonctions des schémas `*_private` (fonctions protégées). */
  privateFunctions: number;
}
export interface BackupManifest {
  version: 1;
  createdAt: string;
  dumpKey: string;
  dumpSha256: string;
  dumpBytes: number;
  counts: BackupCounts;
}
/** Source de la copie : un instantané exporté, gardé ouvert pendant `fn`. */
export interface BackupSource {
  withSnapshot<T>(fn: (snap: { id: string; counts: BackupCounts }) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export interface BackupDeps {
  source: BackupSource;
  /** Variables `PG*` du seul processus `pg_dump` (jamais l'adresse en argument : visible dans `ps`). */
  pgEnv: Record<string, string>;
  recipients: string[];
  s3: S3;
  email: EmailSender;
  operatorEmail: string;
  now: () => Date;
  tmpDir: string;
  isProduction: boolean;
  bin?: { pgDump?: string; age?: string };
  /** Tests : appelé entre l'export de l'instantané et `pg_dump`. */
  afterSnapshot?: () => Promise<void>;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}

/** Texte brut partagé avec la restauration (`psql -At`) : la même requête des deux côtés. */
export const COUNTS_TEXT = `SELECT
  (SELECT count(*) FROM organizations)::int AS organizations,
  (SELECT count(*) FROM invoices)::int AS invoices,
  (SELECT count(*) FROM audit_logs)::int AS audit_logs,
  (SELECT count(*) FROM pg_policies)::int AS policies,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname LIKE '%\\_private')::int AS "privateFunctions"`;
const COUNTS_SQL = sql.raw(COUNTS_TEXT);

/** Comptes lus par la sauvegarde et par la restauration : même requête des deux côtés. */
export async function readCounts(exec: (q: typeof COUNTS_SQL) => Promise<unknown>): Promise<BackupCounts> {
  const r = (await exec(COUNTS_SQL)) as unknown;
  const row = (Array.isArray(r) ? r[0] : (r as { rows?: unknown[] }).rows?.[0]) as BackupCounts | undefined;
  if (!row) throw new Error("comptes illisibles");
  return { organizations: row.organizations, invoices: row.invoices, audit_logs: row.audit_logs, policies: row.policies, privateFunctions: row.privateFunctions };
}
export { COUNTS_SQL };

/** Instantané réel : transaction REPEATABLE READ gardée ouverte pendant `pg_dump --snapshot`. */
export function pgSource(adminUrl: string): BackupSource {
  const { db, close } = createDb(adminUrl);
  return {
    withSnapshot: (fn) =>
      db.transaction(
        async (tx) => {
          const snap = (await tx.execute(sql`SELECT pg_export_snapshot() AS id`)) as unknown as { id: string }[];
          const counts = await readCounts((q) => tx.execute(q));
          return fn({ id: snap[0]!.id, counts });
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),
    close,
  };
}

/** Variables `PG*` tirées de l'adresse d'administration (pour `pg_dump`, `pg_restore`, `psql`). */
export function pgEnvFromUrl(url: string): Record<string, string> {
  const u = new URL(url);
  const env: Record<string, string> = {
    PGHOST: u.hostname,
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")),
  };
  const ssl = u.searchParams.get("sslmode");
  if (ssl) env["PGSSLMODE"] = ssl;
  return env;
}

/** `daily/AAAA-MM-JJ/<horodatage>-<6 car.>.dump.age` et le manifeste du même nom. */
export function backupKeys(now: Date): { dump: string; manifest: string } {
  const iso = now.toISOString();
  const stem = `daily/${iso.slice(0, 10)}/${iso.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")}-${randomBytes(4).toString("hex").slice(0, 6)}`;
  return { dump: `${stem}.dump.age`, manifest: `${stem}.manifest.age` };
}

export async function fileDigest(file: string): Promise<{ sha256: string; bytes: number }> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return { sha256: h.digest("hex"), bytes: (await stat(file)).size };
}

/** 4 h : bien au-delà d'une copie normale, mais une tâche figée finit toujours par un email. */
const PROCESS_TIMEOUT_MS = 4 * 3_600_000;

const recipientArgs = (recipients: string[]) => recipients.flatMap((r) => ["-r", r]);

/** `pg_dump -Fc --snapshot=<id>` → `age` → fichier ; échoue si l'un des deux échoue. Aucune sortie d'erreur gardée. */
function dumpEncrypted(o: { pgDump: string; age: string; snapshot: string; pgEnv: Record<string, string>; recipients: string[]; out: string }): Promise<void> {
  return new Promise((resolve, reject) => {
    const env = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", ...o.pgEnv };
    // Délai de sûreté : un processus figé est arrêté et l'échec part par email (jamais une tâche bloquée).
    const dump = spawn(o.pgDump, ["-Fc", `--snapshot=${o.snapshot}`, "--no-password"], { env, stdio: ["ignore", "pipe", "ignore"], timeout: PROCESS_TIMEOUT_MS });
    const age = spawn(o.age, [...recipientArgs(o.recipients), "-o", o.out], { env: { PATH: env.PATH }, stdio: ["pipe", "ignore", "ignore"], timeout: PROCESS_TIMEOUT_MS });
    dump.stdout.pipe(age.stdin);
    const codes: { dump?: number; age?: number } = {};
    let dumpStopped = false;
    const done = () => {
      if (codes.dump === undefined || codes.age === undefined) return;
      if (dumpStopped && codes.age !== 0) reject(new Error("chiffrement"));
      else if (codes.dump !== 0) reject(new Error("copie de la base"));
      else if (codes.age !== 0) reject(new Error("chiffrement"));
      else resolve();
    };
    dump.on("error", () => ((codes.dump = 127), done()));
    dump.on("exit", (c) => ((codes.dump = c ?? 1), done()));
    const ageEnded = (c: number) => {
      if (codes.age !== undefined) return;
      codes.age = c;
      // age arrêté avant la fin : pg_dump resterait bloqué sur un tuyau plein.
      if (codes.dump === undefined && codes.age !== 0) {
        dumpStopped = true;
        dump.kill("SIGTERM");
      }
      done();
    };
    // age introuvable (« error ») ou arrêté : pg_dump ne doit pas rester bloqué sur un tuyau plein.
    age.on("error", () => ageEnded(127));
    age.on("exit", (c) => ageEnded(c ?? 1));
    age.stdin.on("error", () => {});
  });
}

function encryptText(o: { age: string; recipients: string[]; text: string; out: string }): Promise<void> {
  return new Promise((resolve, reject) => {
    const age = spawn(o.age, [...recipientArgs(o.recipients), "-o", o.out], { env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" }, stdio: ["pipe", "ignore", "ignore"], timeout: 60_000 });
    age.on("error", () => reject(new Error("chiffrement")));
    age.stdin.on("error", () => {});
    age.on("exit", (c) => (c === 0 ? resolve() : reject(new Error("chiffrement"))));
    age.stdin.end(o.text);
  });
}

/** Email d'exploitation : une alerte qui ne part pas fait échouer la tâche (jamais de silence). */
export async function notify(email: EmailSender, to: string, subject: string, text: string): Promise<void> {
  const r = await email.sendEmail({ to, subject, text, fromName: "Timbak exploitation" });
  if (!r.ok) throw new Error(`email d'exploitation non parti (${r.outcome})`);
}

export async function runBackup(deps: BackupDeps): Promise<"OK" | "KO"> {
  const log = deps.log ?? (() => {});
  const bin = { pgDump: deps.bin?.pgDump ?? "pg_dump", age: deps.bin?.age ?? "age" };
  const started = deps.now();
  // Reste d'une sauvegarde tuée (délai de la tâche planifiée) : effacé avant de commencer, sinon le disque se remplit.
  for (const name of await readdir(deps.tmpDir)) if (name.startsWith("sauvegarde-")) await rm(join(deps.tmpDir, name), { recursive: true, force: true });
  const work = await mkdtemp(join(deps.tmpDir, "sauvegarde-"));
  let step = "préparation";
  try {
    if (deps.recipients.length < 2) throw new Error("destinataires");
    const keys = backupKeys(started);
    const dumpFile = join(work, "base.dump.age");
    const manifestFile = join(work, "manifeste.age");
    step = "copie de la base";
    const counts = await deps.source.withSnapshot(async (snap) => {
      await deps.afterSnapshot?.();
      await dumpEncrypted({ pgDump: bin.pgDump, age: bin.age, snapshot: snap.id, pgEnv: deps.pgEnv, recipients: deps.recipients, out: dumpFile });
      return snap.counts;
    });
    if (deps.isProduction && counts.organizations === 0) {
      step = "contrôle";
      throw new Error("aucune entreprise dans la copie");
    }
    const digest = await fileDigest(dumpFile);
    const manifest: BackupManifest = { version: 1, createdAt: started.toISOString(), dumpKey: keys.dump, dumpSha256: digest.sha256, dumpBytes: digest.bytes, counts };
    step = "chiffrement";
    await encryptText({ age: bin.age, recipients: deps.recipients, text: JSON.stringify(manifest), out: manifestFile });
    step = "envoi";
    await deps.s3.put(keys.dump, dumpFile);
    await deps.s3.put(keys.manifest, manifestFile);
    log("sauvegarde_ok", { bytes: digest.bytes, ...counts });
    return "OK";
  } catch (e) {
    const cause = e instanceof Error ? e.message : "inconnue";
    // Le tuyau pg_dump → age dit lequel des deux a échoué.
    if (step === "copie de la base" && cause === "chiffrement") step = "chiffrement";
    log("sauvegarde_ko", { step });
    // Message court et sans contenu : ni adresse, ni sortie brute de pg_dump.
    await notify(
      deps.email,
      deps.operatorEmail,
      "Sauvegarde Timbak : échec",
      `La sauvegarde de cette nuit (${started.toISOString()}) a échoué à l'étape « ${step} » (${cause.startsWith("stockage :") ? cause : step}).\nRien n'a été effacé. Regardez les journaux du service ops dans Coolify, puis relancez « timbak-ops backup ».`,
    );
    return "KO";
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
