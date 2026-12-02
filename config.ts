// Runtime configuration, resolved once at startup from environment variables.
//
// In production the server refuses to start unless the security-critical
// settings are present and sane — there are no built-in fallback secrets.
import crypto from "crypto";
import path from "path";
import validator from "validator";
import { parseBackupKey } from "./services/backupArchive";

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join("\n- ")}`);
    this.name = "ConfigError";
  }
}

export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  isTest: boolean;
  port: number;
  jwtSecret: string;
  /** SQLite file. Point this at a persistent volume in production. */
  databasePath: string;
  /** Root of uploaded media (cars/, reels/, parts/). Persistent volume in production. */
  uploadsDir: string;
  /** Browser origins allowed to call the API cross-origin. Empty = same-origin only. */
  corsOrigins: string[];
  /** Express "trust proxy" setting (needed behind Railway/Render/Fly so rate limits see real IPs). */
  trustProxy: number | boolean;
  /** The header that holds the visitor's address (services/clientAddress.ts). Only set where the platform controls it. */
  clientIpHeader?: string;
  authRateLimitMax: number;
  /** Daily automatic backups next to the database. On in production unless AUTO_BACKUPS=false. */
  autoBackups: boolean;
  /** How long after a start the first backup and storage check run. */
  backupDelayMs: number;
  /** Where operational alerts are emailed. No address, no emails (the log still has them). */
  alertEmail?: string;
  /** Encrypted backups in Cloudflare R2: off unless all five settings are valid. */
  r2?: { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; encryptionKey: Buffer };
  /** Some R2 settings are there, but they are not complete or not valid. */
  r2Misconfigured: boolean;
  /** Optional settings that were ignored because they are not valid. The server logs them and starts. */
  warnings: string[];
  seedDemoData: boolean;
  /** Whether SEED_DEMO_DATA was given a value at all (true or false). */
  seedDemoDataConfigured: boolean;
  /** Optional first-admin bootstrap. */
  adminEmail?: string;
  adminPassword?: string;
  adminPasswordForceReset: boolean;
}

/** Values that have appeared in this repository or its examples and must never be used for real. */
const KNOWN_WEAK_SECRETS = new Set([
  "super-secret-key",
  "your-super-secret-key",
  "secret",
  "changeme",
  "change-me",
]);

const MIN_SECRET_LENGTH = 32;
const MIN_ADMIN_PASSWORD_LENGTH = 12;

function isTrue(value: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes((value || "").trim().toLowerCase());
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): AppConfig {
  const nodeEnv = (env.NODE_ENV || "development").trim();
  const isProduction = nodeEnv === "production";
  const isTest = nodeEnv === "test";
  const problems: string[] = [];

  // --- JWT secret -----------------------------------------------------------
  let jwtSecret = (env.JWT_SECRET || "").trim();
  const secretIsWeak = jwtSecret.length < MIN_SECRET_LENGTH || KNOWN_WEAK_SECRETS.has(jwtSecret);
  if (isProduction) {
    if (!jwtSecret) problems.push("JWT_SECRET is required in production.");
    else if (secretIsWeak) {
      problems.push(`JWT_SECRET must be a random value of at least ${MIN_SECRET_LENGTH} characters (not an example value).`);
    }
  } else if (!jwtSecret || secretIsWeak) {
    // Development/test only: a throwaway secret for this process. Sessions do
    // not survive a restart, and nothing guessable is ever used to sign tokens.
    jwtSecret = crypto.randomBytes(48).toString("hex");
  }

  // --- Email ----------------------------------------------------------------
  const brevoKey = (env.BREVO_API_KEY || "").trim();
  if (isProduction) {
    if (!brevoKey) {
      problems.push("BREVO_API_KEY is required in production (OTP emails cannot be sent without it).");
    } else if (brevoKey.startsWith("xsmtpsib-")) {
      problems.push("BREVO_API_KEY looks like an SMTP key; the transactional API needs an API key (xkeysib-...).");
    } else if (brevoKey === "your-brevo-api-key") {
      problems.push("BREVO_API_KEY is still the example placeholder.");
    }
  }

  // The built-in default sender is only a development convenience: Brevo
  // rejects senders that are not verified in the account.
  const senderEmail = (env.BREVO_SENDER_EMAIL || "").trim();
  if (isProduction && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(senderEmail)) {
    problems.push("BREVO_SENDER_EMAIL is required in production and must be a sender verified in Brevo.");
  }

  // --- reCAPTCHA placeholder guard -------------------------------------------
  if (isProduction && (env.RECAPTCHA_SECRET || "").trim() === "your-recaptcha-secret-key") {
    problems.push("RECAPTCHA_SECRET is still the example placeholder; set a real secret or leave it unset.");
  }

  // --- Storage --------------------------------------------------------------
  const databasePath = path.resolve(cwd, (env.DATABASE_PATH || "automarket.db").trim());
  const uploadsDir = path.resolve(cwd, (env.UPLOADS_DIR || "uploads").trim());

  // --- Hosting platform (Railway) -------------------------------------------
  // Railway tells the process where it runs. Two mistakes there lose data or
  // switch the protections above off without any error, so both stop the start:
  //  * not running in production mode (wrong builder / start command), and
  //  * no volume, or the database / uploads outside it: the container disk is
  //    replaced on every deploy, taking every account and upload with it.
  const onRailway = Boolean((env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_NAME || "").trim());
  if (onRailway && !isProduction) {
    problems.push("This service runs on Railway but NODE_ENV is not \"production\"; deploy it with the repository Dockerfile.");
  }
  if (onRailway && isProduction && !isTrue(env.ALLOW_EPHEMERAL_STORAGE)) {
    const mount = (env.RAILWAY_VOLUME_MOUNT_PATH || "").trim();
    const inside = (target: string) => {
      const rel = path.relative(path.resolve(cwd, mount), target);
      return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    };
    if (!mount) {
      problems.push("No Railway volume is attached. Add a Volume mounted at /data (the database and uploads would be lost on every deploy).");
    } else {
      if (!inside(databasePath)) problems.push(`DATABASE_PATH (${databasePath}) is not on the Railway volume mounted at ${mount}.`);
      if (!inside(uploadsDir)) problems.push(`UPLOADS_DIR (${uploadsDir}) is not on the Railway volume mounted at ${mount}.`);
    }
  }

  // --- Network --------------------------------------------------------------
  const corsOrigins = (env.CORS_ORIGINS || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  for (const origin of corsOrigins) {
    if (!/^https?:\/\/[^/]+$/.test(origin)) problems.push(`CORS_ORIGINS entry "${origin}" is not an origin (scheme://host[:port]).`);
    else if (isProduction && origin.startsWith("http://")) problems.push(`CORS_ORIGINS entry "${origin}" must use https in production.`);
  }

  let trustProxy: number | boolean = isProduction ? 1 : false;
  const rawTrust = (env.TRUST_PROXY || "").trim();
  if (rawTrust) {
    if (/^\d+$/.test(rawTrust)) trustProxy = Number(rawTrust);
    else if (rawTrust === "false") trustProxy = false;
    else problems.push("TRUST_PROXY must be a number of proxy hops or \"false\".");
  }

  const port = Number(env.PORT) || 3000;

  const rawLimit = (env.AUTH_RATE_LIMIT_MAX || "").trim();
  let authRateLimitMax = 5;
  if (rawLimit) {
    if (isProduction) problems.push("AUTH_RATE_LIMIT_MAX may not be overridden in production.");
    else if (/^\d+$/.test(rawLimit) && Number(rawLimit) > 0) authRateLimitMax = Number(rawLimit);
  }

  // --- Demo data ------------------------------------------------------------
  // Opt-in everywhere. The seed only ever runs against a completely empty
  // database and never deletes anything, so it is safe to leave on; demo
  // dealer accounts are created with passwords nobody knows.
  const seedDemoData = isTrue(env.SEED_DEMO_DATA);

  // --- First admin ----------------------------------------------------------
  // Written the way sign-in writes every address (Gmail loses its dots and
  // "+" part). Otherwise an administrator could be created whom nobody can
  // sign in as.
  const rawAdminEmail = (env.ADMIN_EMAIL || "").trim().toLowerCase();
  const adminEmail = (validator.isEmail(rawAdminEmail) && validator.normalizeEmail(rawAdminEmail)) || rawAdminEmail || undefined;
  const adminPassword = env.ADMIN_PASSWORD || undefined;
  if (adminEmail || adminPassword) {
    // ADMIN_EMAIL alone is fine: the password is meant to be removed once the
    // account exists, and doing so must never stop the server from starting.
    if (!adminEmail) problems.push("ADMIN_PASSWORD needs ADMIN_EMAIL.");
    else {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminEmail)) problems.push("ADMIN_EMAIL is not a valid email address.");
      if (adminPassword && adminPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
        problems.push(`ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`);
      }
    }
  }

  // --- Backups and alerts ----------------------------------------------------
  const rawBackups = (env.AUTO_BACKUPS || "").trim();
  const autoBackups = rawBackups ? isTrue(rawBackups) : isProduction;
  // Alerts are optional: a mistyped address must never stop the site from starting.
  const warnings: string[] = [];
  const rawIpHeader = (env.CLIENT_IP_HEADER || "").trim().toLowerCase();
  if (rawIpHeader && !["x-real-ip", "none"].includes(rawIpHeader)) {
    warnings.push("CLIENT_IP_HEADER must be x-real-ip or none, so it was ignored.");
  }
  const clientIpHeader = rawIpHeader === "x-real-ip" || (onRailway && rawIpHeader !== "none") ? "x-real-ip" : undefined;
  const rawAlertEmail = (env.ALERT_EMAIL || "").trim();
  const alertEmail = validator.isEmail(rawAlertEmail) ? rawAlertEmail : undefined;
  if (rawAlertEmail && !alertEmail) warnings.push("ALERT_EMAIL is not one valid email address, so no alert emails will be sent.");

  // Like alerts, off-site backups can never stop the site from starting. A
  // mistake in their settings is logged and shown in /api/health instead.
  const r2Names = ["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "BACKUP_ENCRYPTION_KEY"] as const;
  const r2Value = (name: string) => (env[name] || "").trim();
  const r2Bad: string[] = r2Names.filter((name) => !r2Value(name));
  let r2: AppConfig["r2"];
  let r2Misconfigured = false;
  if (r2Bad.length < r2Names.length) {
    const encryptionKey = parseBackupKey(r2Value("BACKUP_ENCRYPTION_KEY"));
    if (r2Value("R2_ACCOUNT_ID") && !/^[0-9a-f]{32}$/.test(r2Value("R2_ACCOUNT_ID"))) r2Bad.push("R2_ACCOUNT_ID");
    if (r2Value("R2_BUCKET") && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(r2Value("R2_BUCKET"))) r2Bad.push("R2_BUCKET");
    if (r2Value("BACKUP_ENCRYPTION_KEY") && !encryptionKey) r2Bad.push("BACKUP_ENCRYPTION_KEY");
    // Only for tests, which use a storage server on this computer.
    const testEndpoint = isTest ? r2Value("R2_TEST_ENDPOINT") : "";
    if (r2Bad.length === 0 && encryptionKey) {
      r2 = {
        endpoint: testEndpoint || `https://${r2Value("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
        bucket: r2Value("R2_BUCKET"),
        accessKeyId: r2Value("R2_ACCESS_KEY_ID"),
        secretAccessKey: r2Value("R2_SECRET_ACCESS_KEY"),
        encryptionKey,
      };
    } else {
      r2Misconfigured = true;
      warnings.push(`Off-site backups are OFF: check ${r2Bad.join(", ")}.`);
    }
  }

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    nodeEnv,
    isProduction,
    isTest,
    port,
    jwtSecret,
    databasePath,
    uploadsDir,
    corsOrigins,
    trustProxy,
    clientIpHeader,
    authRateLimitMax,
    autoBackups,
    backupDelayMs: isTest ? 500 : 60_000,
    alertEmail,
    r2,
    r2Misconfigured,
    warnings,
    seedDemoData,
    seedDemoDataConfigured: (env.SEED_DEMO_DATA || "").trim() !== "",
    adminEmail,
    adminPassword,
    adminPasswordForceReset: isTrue(env.ADMIN_PASSWORD_FORCE_RESET),
  };
}
