// Health report and alerts (services/monitoring.ts). Nothing is sent anywhere.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, test } from "node:test";
import Database from "better-sqlite3";
import { sendAlertEmail } from "../services/emailService";
import {
  ALERT_REPEAT_MS,
  BACKUP_LATE_MS,
  createMonitoring,
  EMAIL_FAILURES_FOR_ALERT,
  MonitoringOptions,
  SERVER_ERRORS_FOR_ALERT,
} from "../services/monitoring";
import { initOtpService, sendOtp } from "../services/otpService";
import { sendTestAlert } from "../services/testAlert";

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse("2026-12-01T00:00:00Z");

const realError = console.error;
let log: string[] = [];
beforeEach(() => {
  log = [];
  console.error = (...parts: unknown[]) => void log.push(parts.join(" "));
});
afterEach(() => {
  console.error = realError;
});

function setup(overrides: Partial<MonitoringOptions> = {}) {
  const emails: { subject: string; text: string }[] = [];
  const state = { free: 5000, lastBackup: new Date(T0) as Date | null, databaseBroken: false };
  const monitoring = createMonitoring({
    startedAt: T0,
    checkDatabase: () => {
      if (state.databaseBroken) throw new Error("SQLITE_CORRUPT: /data/automarket.db");
    },
    freeBytes: () => state.free,
    lowStorageBytes: 1000,
    lastBackupAt: () => state.lastBackup,
    sendAlertEmail: async (subject, text) => void emails.push({ subject, text }),
    ...overrides,
  });
  return { monitoring, emails, state };
}

describe("health", () => {
  test("everything fine", () => {
    const { monitoring } = setup();
    assert.deepEqual(monitoring.health(T0 + 90_000), {
      httpStatus: 200,
      body: { status: "ok", uptime: 90, checks: { database: "ok", storage: "ok", backup: "ok", offsite: "off", email: "ok" } },
    });
  });

  test("only an unusable database answers 503, and no internal detail is shown", () => {
    const { monitoring, state } = setup();
    state.databaseBroken = true;
    const report = monitoring.health(T0);
    assert.equal(report.httpStatus, 503);
    assert.equal(report.body.status, "unavailable");
    assert.doesNotMatch(JSON.stringify(report), /SQLITE|\/data/);
  });

  test("a late backup or low storage is reported without taking the site down", () => {
    const { monitoring, state } = setup();
    const late = monitoring.health(T0 + BACKUP_LATE_MS + 1);
    assert.deepEqual([late.httpStatus, late.body.status, late.body.checks!.backup], [200, "degraded", "late"]);
    state.lastBackup = new Date(T0 + BACKUP_LATE_MS);
    state.free = 999;
    const low = monitoring.health(T0 + BACKUP_LATE_MS + 1);
    assert.deepEqual([low.httpStatus, low.body.status, low.body.checks!.storage], [200, "degraded", "low"]);
  });

  test("a new server has an hour for its first backup", () => {
    const { monitoring, state } = setup();
    state.lastBackup = null;
    assert.deepEqual([monitoring.health(T0 + 1000).body.status, monitoring.health(T0 + 1000).body.checks!.backup], ["ok", "pending"]);
    assert.deepEqual([monitoring.health(T0 + HOUR).body.status, monitoring.health(T0 + HOUR).body.checks!.backup], ["degraded", "late"]);
  });

  test("storage that cannot be read is reported, and the site stays up", () => {
    const { monitoring } = setup({ lastBackupAt: () => { throw new Error("EIO"); } });
    const report = monitoring.health(T0);
    assert.deepEqual([report.httpStatus, report.body.status], [200, "degraded"]);
  });
});

describe("off-site backups and database alerts", () => {
  test("a late or misconfigured off-site backup is reported without taking the site down", () => {
    for (const [state, status] of [["ok", "ok"], ["pending", "ok"], ["late", "degraded"], ["misconfigured", "degraded"]] as const) {
      const { monitoring } = setup({ offsiteState: () => state });
      const health = monitoring.health(T0 + HOUR);
      assert.deepEqual([health.httpStatus, health.body.status, health.body.checks?.offsite], [200, status, state]);
    }
  });

  test("an unusable database raises one alert, however often health is checked", async () => {
    const { monitoring, emails } = setup({
      checkDatabase: () => {
        throw new Error("disk I/O error");
      },
    });
    for (let i = 0; i < 20; i++) assert.equal(monitoring.health(T0 + i * 1000).httpStatus, 503);
    await new Promise((r) => setImmediate(r));
    assert.equal(emails.length, 1);
    assert.match(emails[0].subject, /database cannot be read/);
  });
});

describe("alerts", () => {
  test("each kind is logged every time but emailed at most once every six hours", async () => {
    const { monitoring, emails } = setup();
    await monitoring.alert("backup", "disk full", T0);
    await monitoring.alert("backup", "disk full", T0 + HOUR);
    await monitoring.alert("storage", "low", T0 + HOUR);
    assert.deepEqual(emails.map((e) => e.subject), ["Asuaq Cars alert: Automatic backup failed", "Asuaq Cars alert: Server storage is low"]);
    assert.match(emails[0].text, /disk full/);
    await monitoring.alert("backup", "disk full", T0 + ALERT_REPEAT_MS);
    assert.equal(emails.length, 3);
    assert.equal(log.filter((l) => l.startsWith("[ALERT] backup")).length, 3);
  });

  test("an alert email that fails is tried again next time and never throws", async () => {
    let attempts = 0;
    const { monitoring } = setup({ sendAlertEmail: async () => { attempts++; throw new Error("Brevo API error (401)"); } });
    await monitoring.alert("backup", "x", T0);
    await monitoring.alert("backup", "x", T0 + 1000);
    assert.equal(attempts, 2);
  });

  test("without an alert address, alerts are only logged", async () => {
    const { monitoring } = setup({ sendAlertEmail: undefined });
    await monitoring.alert("backup", "x", T0);
    assert.deepEqual(log, ["[ALERT] backup: x"]);
  });

  test("repeated server errors raise one alert; a few scattered ones do not", () => {
    const { monitoring, emails } = setup();
    for (let i = 0; i < SERVER_ERRORS_FOR_ALERT * 3; i++) monitoring.recordServerError(T0 + i * 60_000);
    assert.equal(emails.length, 0, "one a minute is not a burst");
    const burst = T0 + 10 * HOUR;
    for (let i = 0; i < SERVER_ERRORS_FOR_ALERT * 2; i++) monitoring.recordServerError(burst + i);
    assert.deepEqual(emails.map((e) => e.subject), ["Asuaq Cars alert: Repeated server errors"]);
  });

  test("low storage raises an alert by itself; enough storage does not", () => {
    const { monitoring, emails, state } = setup();
    monitoring.checkStorage(T0);
    assert.equal(emails.length, 0);
    state.free = 10;
    monitoring.checkStorage(T0);
    assert.equal(emails.length, 1);
  });
});

describe("the test alert", () => {
  const env = (overrides: Record<string, string> = {}) =>
    ({
      NODE_ENV: "production",
      JWT_SECRET: "k".repeat(16) + "9f3b7a1c5d2e8f4a6b0c",
      BREVO_API_KEY: "xkeysib-test-value",
      BREVO_SENDER_EMAIL: "no-reply@example.com",
      ALERT_EMAIL: "alerts@souq-elsyrat.com",
      ...overrides,
    }) as NodeJS.ProcessEnv;

  test("goes to ALERT_EMAIL, and never reports success when nothing was sent", async () => {
    const sent: string[] = [];
    const send = async (to: string, subject: string) => void sent.push(`${to}: ${subject}`);
    await sendTestAlert(env(), send);
    assert.deepEqual(sent, ["alerts@souq-elsyrat.com: Asuaq Cars alert: test"]);

    await assert.rejects(sendTestAlert(env({ ALERT_EMAIL: "" }), send), /ALERT_EMAIL is not set/);
    await assert.rejects(sendTestAlert(env({ ALERT_EMAIL: "owner" }), send), /ALERT_EMAIL is not one valid email address/);
    await assert.rejects(sendTestAlert(env({ BREVO_API_KEY: "", NODE_ENV: "test" }), send), /BREVO_API_KEY is not set/);
    const refused = async () => {
      throw new Error("Brevo API error (401)");
    };
    await assert.rejects(sendTestAlert(env(), refused), /Brevo API error \(401\)/);
    assert.equal(sent.length, 1);
  });

  test("the command exits with 1 when nothing was sent", () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", "services/testAlert.ts"], {
      env: { ...process.env, ...env({ ALERT_EMAIL: "" }) },
      encoding: "utf8",
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /NOT SENT: ALERT_EMAIL is not set/);
  });
});

describe("email delivery", () => {
  test("three failures in a row show in health, and one success clears it", () => {
    const { monitoring, emails } = setup();
    for (let i = 1; i < EMAIL_FAILURES_FOR_ALERT; i++) monitoring.recordEmailResult(false, T0);
    assert.equal(monitoring.health(T0).body.status, "ok");
    monitoring.recordEmailResult(false, T0);
    const failing = monitoring.health(T0);
    assert.deepEqual([failing.httpStatus, failing.body.status, failing.body.checks!.email], [200, "degraded", "failing"]);
    assert.equal(emails.length, 0, "failing email is not reported by email");
    assert.equal(log.length, 1);
    monitoring.recordEmailResult(true, T0);
    assert.equal(monitoring.health(T0).body.status, "ok");
  });

  test("a code email the provider refuses is recorded as failed, never as sent", async () => {
    const db = new Database(":memory:");
    const results: boolean[] = [];
    initOtpService(db, (delivered) => results.push(delivered));
    const realFetch = globalThis.fetch;
    process.env.BREVO_API_KEY = "xkeysib-test-value";
    try {
      globalThis.fetch = (async () => new Response("{}", { status: 401 })) as typeof fetch;
      assert.equal((await sendOtp("a@test.invalid", "register", "203.0.113.1")).success, false);
      globalThis.fetch = (async () => new Response("{}", { status: 201 })) as typeof fetch;
      assert.equal((await sendOtp("b@test.invalid", "register", "203.0.113.2")).success, true);
      assert.deepEqual(results, [false, true]);
      assert.ok(log.every((l) => !l.includes("xkeysib")), "the API key is never logged");
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.BREVO_API_KEY;
      db.close();
    }
  });

  test("alert text is escaped in the email", async () => {
    const realFetch = globalThis.fetch;
    process.env.BREVO_API_KEY = "xkeysib-test-value";
    let body: any;
    try {
      globalThis.fetch = (async (_url: any, init: any) => {
        body = JSON.parse(init.body);
        return new Response("{}", { status: 201 });
      }) as typeof fetch;
      await sendAlertEmail("owner@test.invalid", "Alert", "<b>1 & 2</b>\nnext");
      assert.match(body.htmlContent, /&lt;b&gt;1 &amp; 2&lt;\/b&gt;<br\/>next/);
      assert.deepEqual(body.to, [{ email: "owner@test.invalid" }]);
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.BREVO_API_KEY;
    }
  });
});
