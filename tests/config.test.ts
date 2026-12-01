import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../config";

const STRONG_SECRET = "k".repeat(16) + "9f3b7a1c5d2e8f4a6b0c";

function prodEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    JWT_SECRET: STRONG_SECRET,
    BREVO_API_KEY: "xkeysib-test-value",
    BREVO_SENDER_EMAIL: "no-reply@example.com",
    ...overrides,
  } as NodeJS.ProcessEnv;
}

function problemsOf(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env, "/app");
    return [];
  } catch (e) {
    assert.ok(e instanceof ConfigError, "expected a ConfigError");
    return e.problems;
  }
}

test("a complete production configuration is accepted", () => {
  const config = loadConfig(prodEnv(), "/app");
  assert.equal(config.isProduction, true);
  assert.equal(config.jwtSecret, STRONG_SECRET);
  assert.equal(config.trustProxy, 1);
  assert.deepEqual(config.corsOrigins, []);
  assert.equal(config.authRateLimitMax, 5);
  assert.equal(config.seedDemoData, false);
});

test("production refuses to start without a JWT secret", () => {
  assert.match(problemsOf(prodEnv({ JWT_SECRET: undefined })).join("\n"), /JWT_SECRET is required/);
  assert.match(problemsOf(prodEnv({ JWT_SECRET: "" })).join("\n"), /JWT_SECRET is required/);
});

test("production rejects example, legacy and short JWT secrets", () => {
  for (const weak of ["super-secret-key", "your-super-secret-key", "secret", "short-but-not-listed"]) {
    assert.match(problemsOf(prodEnv({ JWT_SECRET: weak })).join("\n"), /JWT_SECRET must be a random value/, weak);
  }
});

test("production requires a Brevo API key of the right kind and a sender", () => {
  assert.match(problemsOf(prodEnv({ BREVO_API_KEY: undefined })).join("\n"), /BREVO_API_KEY is required/);
  assert.match(problemsOf(prodEnv({ BREVO_API_KEY: "xsmtpsib-abc" })).join("\n"), /SMTP key/);
  assert.match(problemsOf(prodEnv({ BREVO_API_KEY: "your-brevo-api-key" })).join("\n"), /placeholder/);
  assert.match(problemsOf(prodEnv({ BREVO_SENDER_EMAIL: undefined })).join("\n"), /BREVO_SENDER_EMAIL is required/);
});

test("production rejects placeholder captcha and rate-limit overrides; demo seeding is opt-in", () => {
  assert.equal(loadConfig(prodEnv(), "/app").seedDemoData, false);
  assert.equal(loadConfig(prodEnv({ SEED_DEMO_DATA: "true" }), "/app").seedDemoData, true);
  assert.match(problemsOf(prodEnv({ RECAPTCHA_SECRET: "your-recaptcha-secret-key" })).join("\n"), /RECAPTCHA_SECRET/);
  assert.match(problemsOf(prodEnv({ AUTH_RATE_LIMIT_MAX: "1000" })).join("\n"), /AUTH_RATE_LIMIT_MAX/);
});

test("CORS origins are parsed and must be https origins in production", () => {
  const config = loadConfig(prodEnv({ CORS_ORIGINS: "https://souq.example.com/, https://www.souq.example.com" }), "/app");
  assert.deepEqual(config.corsOrigins, ["https://souq.example.com", "https://www.souq.example.com"]);
  assert.match(problemsOf(prodEnv({ CORS_ORIGINS: "http://souq.example.com" })).join("\n"), /https/);
  assert.match(problemsOf(prodEnv({ CORS_ORIGINS: "souq.example.com/path" })).join("\n"), /not an origin/);
});

test("removing ADMIN_PASSWORD once the account exists never stops the server; a password alone is refused", () => {
  const config = loadConfig(prodEnv({ ADMIN_EMAIL: "a@example.com" }), "/app");
  assert.equal(config.adminEmail, "a@example.com");
  assert.equal(config.adminPassword, undefined);
  assert.match(problemsOf(prodEnv({ ADMIN_PASSWORD: "a-long-enough-pass" })).join("\n"), /needs ADMIN_EMAIL/);
  assert.match(problemsOf(prodEnv({ ADMIN_EMAIL: "not-an-email" })).join("\n"), /not a valid email/);
});

test("the administrator's address is stored the way sign-in writes it, so they can sign in", () => {
  const adminEmail = (value: string) => loadConfig(prodEnv({ ADMIN_EMAIL: value }), "/app").adminEmail;
  assert.equal(adminEmail("First.Last@Gmail.com"), "firstlast@gmail.com");
  assert.equal(adminEmail("owner+admin@gmail.com"), "owner@gmail.com");
  assert.equal(adminEmail("First.Last@Example.com"), "first.last@example.com");
});

test("backups are on in production and can be switched", () => {
  assert.equal(loadConfig(prodEnv(), "/app").autoBackups, true);
  assert.equal(loadConfig(prodEnv({ AUTO_BACKUPS: "false" }), "/app").autoBackups, false);
  assert.equal(loadConfig({ NODE_ENV: "test" } as NodeJS.ProcessEnv, "/app").autoBackups, false);
});

test("alerts can go to any real address, and a mistyped one never stops the server", () => {
  assert.equal(loadConfig(prodEnv(), "/app").alertEmail, undefined);
  assert.deepEqual(loadConfig(prodEnv(), "/app").warnings, []);
  for (const address of ["owner@example.com", "alerts@souq-elsyrat.com", "boss.sales+site@mail.example.com.eg"]) {
    const config = loadConfig(prodEnv({ ALERT_EMAIL: ` ${address} ` }), "/app");
    assert.equal(config.alertEmail, address);
    assert.deepEqual(config.warnings, []);
  }
  for (const mistyped of ["owner", "owner@examplecom", "own er@example.com", "one@example.com, two@example.com"]) {
    const config = loadConfig(prodEnv({ ALERT_EMAIL: mistyped }), "/app");
    assert.equal(config.alertEmail, undefined, mistyped);
    assert.equal(config.warnings.length, 1, mistyped);
    assert.ok(config.warnings[0].startsWith("ALERT_EMAIL ") && !config.warnings[0].includes(mistyped), "names the setting, not its value");
  }
});

test("admin bootstrap needs a long password", () => {
  assert.match(problemsOf(prodEnv({ ADMIN_EMAIL: "a@example.com", ADMIN_PASSWORD: "short" })).join("\n"), /at least 12/);
  const config = loadConfig(prodEnv({ ADMIN_EMAIL: "Admin@Example.com", ADMIN_PASSWORD: "a-long-enough-pass" }), "/app");
  assert.equal(config.adminEmail, "admin@example.com");
});

test("storage paths come from the environment", () => {
  const config = loadConfig(prodEnv({ DATABASE_PATH: "/data/souq.db", UPLOADS_DIR: "/data/uploads" }), "/app");
  assert.match(config.databasePath.replace(/\\/g, "/"), /\/data\/souq\.db$/);
  assert.match(config.uploadsDir.replace(/\\/g, "/"), /\/data\/uploads$/);
});

test("development never signs with a guessable secret", () => {
  const a = loadConfig({ NODE_ENV: "development" } as NodeJS.ProcessEnv, "/app");
  const b = loadConfig({ NODE_ENV: "development", JWT_SECRET: "your-super-secret-key" } as NodeJS.ProcessEnv, "/app");
  assert.ok(a.jwtSecret.length >= 64);
  assert.ok(b.jwtSecret.length >= 64);
  assert.notEqual(a.jwtSecret, b.jwtSecret, "a fresh random secret per process");
  assert.notEqual(b.jwtSecret, "your-super-secret-key");
  assert.equal(a.isProduction, false);
  assert.equal(a.trustProxy, false);
});

test("on Railway the database and uploads must live on an attached volume", () => {
  const railway = { RAILWAY_PROJECT_ID: "p", RAILWAY_ENVIRONMENT_NAME: "production", DATABASE_PATH: "/data/automarket.db", UPLOADS_DIR: "/data/uploads" };

  // No volume attached: every deploy would start from an empty disk.
  assert.match(problemsOf(prodEnv(railway)).join("\n"), /No Railway volume is attached/);

  // Volume attached where the Dockerfile expects it.
  const ok = loadConfig(prodEnv({ ...railway, RAILWAY_VOLUME_MOUNT_PATH: "/data" }), "/app");
  assert.equal(ok.isProduction, true);

  // Volume mounted somewhere else, or only one of the two paths on it.
  const elsewhere = problemsOf(prodEnv({ ...railway, RAILWAY_VOLUME_MOUNT_PATH: "/mnt/storage" })).join("\n");
  assert.match(elsewhere, /DATABASE_PATH .* is not on the Railway volume/);
  assert.match(elsewhere, /UPLOADS_DIR .* is not on the Railway volume/);
  const half = problemsOf(prodEnv({ ...railway, RAILWAY_VOLUME_MOUNT_PATH: "/data", UPLOADS_DIR: "/app/uploads" })).join("\n");
  assert.doesNotMatch(half, /DATABASE_PATH/);
  assert.match(half, /UPLOADS_DIR/);
  // A sibling folder that only shares the prefix is not on the volume.
  assert.match(problemsOf(prodEnv({ ...railway, RAILWAY_VOLUME_MOUNT_PATH: "/data", DATABASE_PATH: "/database/a.db" })).join("\n"), /DATABASE_PATH/);

  // Explicit opt-out for a throwaway service.
  assert.deepEqual(problemsOf(prodEnv({ ...railway, ALLOW_EPHEMERAL_STORAGE: "true" })), []);
});

test("on Railway the service must run in production mode; elsewhere nothing changes", () => {
  assert.match(
    problemsOf({ NODE_ENV: "development", RAILWAY_PROJECT_ID: "p" } as NodeJS.ProcessEnv).join("\n"),
    /NODE_ENV is not "production"/
  );
  assert.match(problemsOf({ RAILWAY_ENVIRONMENT_NAME: "production" } as NodeJS.ProcessEnv).join("\n"), /NODE_ENV is not "production"/);
  // Not on Railway: no volume rules, development still starts.
  assert.deepEqual(problemsOf(prodEnv()), []);
  assert.deepEqual(problemsOf({ NODE_ENV: "development" } as NodeJS.ProcessEnv), []);
});
