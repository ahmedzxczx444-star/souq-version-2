// Verification-email send limits (5 per email and 5 per IP per hour, one code
// per address every 60 s). Runs sendOtp against an in-memory database; with no
// BREVO_API_KEY the email is only simulated, and the provider-failure test
// replaces fetch, so nothing leaves the machine.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import Database from "better-sqlite3";
import { initOtpService, sendOtp } from "../services/otpService";

const db = new Database(":memory:");
initOtpService(db);

const realLog = console.log;
beforeEach(() => {
  db.prepare("DELETE FROM otp_send_log").run();
  db.prepare("DELETE FROM otp_codes").run();
  delete process.env.BREVO_API_KEY;
  console.log = () => {}; // the simulated send prints a line per email
});

/** Log rows as earlier sends would have left them; `age` is an SQLite modifier such as "-5 minutes". */
function priorSends(n: number, row: { email?: (i: number) => string; ip?: (i: number) => string; age?: string; createdAt?: string }) {
  for (let i = 0; i < n; i++) {
    const email = row.email ? row.email(i) : `earlier${i}@test.invalid`;
    const ip = row.ip ? row.ip(i) : `10.9.0.${i}`;
    if (row.createdAt !== undefined) {
      db.prepare("INSERT INTO otp_send_log (email, ip, purpose, created_at) VALUES (?, ?, 'register', ?)").run(email, ip, row.createdAt);
    } else {
      db.prepare("INSERT INTO otp_send_log (email, ip, purpose, created_at) VALUES (?, ?, 'register', datetime('now', ?))").run(email, ip, row.age ?? "-1 minutes");
    }
  }
}

const sends = () => (db.prepare("SELECT COUNT(*) c FROM otp_send_log").get() as { c: number }).c;

test("the first request is sent and recorded", async () => {
  const r = await sendOtp("first@test.invalid", "register", "10.0.0.1");
  assert.deepEqual(r, { success: true });
  assert.equal(sends(), 1);
});

test("requests within the hourly limit are sent", async () => {
  priorSends(4, { email: () => "within@test.invalid" });
  const r = await sendOtp("within@test.invalid", "register", "10.0.0.2");
  assert.equal(r.success, true, "the 5th send in an hour is allowed");
});

test("a 6th code for the same email within an hour is refused, whatever the IP", async () => {
  priorSends(5, { email: () => "busy@test.invalid", ip: (i) => `172.16.0.${i}` });
  const r = await sendOtp("busy@test.invalid", "register", "192.168.1.50");
  assert.equal(r.success, false);
  assert.match(r.error!, /this email/);
  assert.equal(sends(), 5, "a refused request is not recorded and sends nothing");
});

test("different addresses from one IP: 5 per hour, then refused", async () => {
  const results = [];
  for (let i = 0; i < 7; i++) results.push(await sendOtp(`many${i}@test.invalid`, "register", "10.0.0.3"));
  assert.deepEqual(results.map((r) => r.success), [true, true, true, true, true, false, false]);
  assert.match(results[5].error!, /this network/);
});

test("sends older than an hour no longer count", async () => {
  priorSends(5, { email: () => "stale@test.invalid", ip: () => "10.0.0.4", age: "-61 minutes" });
  const r = await sendOtp("stale@test.invalid", "register", "10.0.0.4");
  assert.equal(r.success, true);
});

test("rows written in ISO format are counted too, so the format cannot be used to slip past", async () => {
  const iso = new Date(Date.now() - 5 * 60_000).toISOString(); // 2026-..T..Z, five minutes ago
  priorSends(5, { email: () => "iso@test.invalid", createdAt: iso });
  const r = await sendOtp("iso@test.invalid", "register", "10.0.0.5");
  assert.equal(r.success, false);
});

test("a row whose time cannot be read counts as recent", async () => {
  priorSends(5, { ip: () => "10.0.0.6", createdAt: "not-a-time" });
  const r = await sendOtp("fresh@test.invalid", "register", "10.0.0.6");
  assert.equal(r.success, false);
});

test("the 60-second resend cooldown still applies to one address", async () => {
  assert.equal((await sendOtp("cool@test.invalid", "register", "10.0.0.7")).success, true);
  const again = await sendOtp("cool@test.invalid", "register", "10.0.0.7");
  assert.equal(again.success, false);
  assert.ok(again.cooldownSeconds! > 0 && again.cooldownSeconds! <= 60);
});

test("concurrent requests from one IP cannot exceed the limit", async () => {
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => sendOtp(`race${i}@test.invalid`, "register", "10.0.0.8")));
  assert.equal(results.filter((r) => r.success).length, 5);
  assert.equal(sends(), 5);
});

test("a send the email provider fails is reported and still counts toward the limit", async () => {
  process.env.BREVO_API_KEY = "xkeysib-test-value";
  process.env.BREVO_SENDER_EMAIL = "no-reply@test.invalid";
  const realFetch = globalThis.fetch;
  const realError = console.error;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response("{}", { status: 500 }); }) as typeof fetch;
  console.error = () => {};
  try {
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await sendOtp(`down${i}@test.invalid`, "register", "10.0.0.9"));
    assert.deepEqual(results.map((r) => r.success), [false, false, false, false, false, false]);
    assert.match(results[0].error!, /Failed to send/);
    assert.match(results[5].error!, /this network/, "after 5 failed sends the 6th is refused without calling the provider");
    assert.equal(calls, 5);
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
    console.log = realLog;
  }
});
