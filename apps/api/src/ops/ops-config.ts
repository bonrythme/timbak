/**
 * Réglages des tâches d'exploitation (T4.3 1a, ADR-047). Un chargeur par machine :
 * - VPS (`backup`) : administrateur de la base + deux clés PUBLIQUES `age` + écriture sur le stockage ;
 * - machine de contrôle (`watch`, `restore-check`) : lecture du stockage + clé de test privée montée en fichier.
 * Les valeurs ne sont jamais écrites dans un message d'erreur.
 */
type Env = Record<string, string | undefined>;

export interface CommonOpsConfig {
  s3: { endpoint: string; region: string; bucket: string; accessKey: string; secretKey: string };
  brevoApiKey: string;
  emailFrom: string;
  operatorEmail: string;
}
export interface BackupConfig extends CommonOpsConfig {
  adminDatabaseUrl: string;
  recipients: string[];
}
export interface ControlConfig extends CommonOpsConfig {
  identityFile: string;
  /** Dossier réservé à la restauration de contrôle (volume `restore-tmp`), vidé à chaque passage. */
  restoreTmpDir: string;
}

const need = (env: Env, name: string) => {
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} est obligatoire.`);
  return v;
};

function loadCommon(env: Env): CommonOpsConfig {
  const endpoint = need(env, "S3_ENDPOINT").replace(/\/+$/, "");
  if (!/^https:\/\//.test(endpoint) && !/^http:\/\/127\.0\.0\.1(:\d+)?$/.test(endpoint)) throw new Error("S3_ENDPOINT doit être une adresse https.");
  return {
    s3: { endpoint, region: need(env, "S3_REGION"), bucket: need(env, "S3_BUCKET"), accessKey: need(env, "S3_ACCESS_KEY"), secretKey: need(env, "S3_SECRET_KEY") },
    brevoApiKey: need(env, "BREVO_API_KEY"),
    emailFrom: need(env, "EMAIL_FROM"),
    operatorEmail: need(env, "OPS_EMAIL"),
  };
}

export function loadBackupConfig(env: Env): BackupConfig {
  const adminDatabaseUrl = need(env, "ADMIN_DATABASE_URL");
  const recipients = need(env, "BACKUP_RECIPIENTS").split(/[\s,]+/).filter(Boolean);
  if (recipients.length !== 2 || new Set(recipients).size !== 2 || !recipients.every((r) => /^age1[0-9a-z]{58}$/.test(r))) {
    throw new Error("BACKUP_RECIPIENTS doit contenir deux clés publiques age distinctes (celle de Nicolas, puis la clé de test).");
  }
  return { ...loadCommon(env), adminDatabaseUrl, recipients };
}

export function loadControlConfig(env: Env): ControlConfig {
  if (env["ADMIN_DATABASE_URL"]?.trim()) throw new Error("La machine de contrôle ne doit pas avoir ADMIN_DATABASE_URL.");
  const restoreTmpDir = env["RESTORE_TMP_DIR"]?.trim() || "/var/tmp/timbak-restore";
  // Ce dossier est vidé à chaque passage : jamais un autre que celui réservé à la restauration.
  if (!/^\/[^\0]*\/timbak-restore[^/]*$/.test(restoreTmpDir)) throw new Error("RESTORE_TMP_DIR doit être un dossier réservé nommé timbak-restore….");
  return { ...loadCommon(env), identityFile: env["RESTORE_IDENTITY_FILE"]?.trim() || "/run/timbak/cle-test.txt", restoreTmpDir };
}
