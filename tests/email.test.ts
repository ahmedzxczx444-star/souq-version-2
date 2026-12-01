// OTP email delivery through Brevo. fetch is replaced, so no request leaves
// the machine and no real email is sent.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import Database from "better-sqlite3";
import { initOtpService, sendOtp } from "../services/otpService";

const db = new Database(":memory:");
initOtpService(db);

const realFetch = globalThis.fetch;
const realError = console.error;
let calls: { url: string; init: RequestInit }[] = [];

function mockFetch(respond: () => Response | Promise<Response>) {
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return respond();
  }) as typeof fetch;
}

beforeEach(() => {
  calls = [];
  console.error = () => {};
  process.env.BREVO_API_KEY = "xkeysib-test-value";
  process.env.BREVO_SENDER_EMAIL = "no-reply@test.invalid";
  process.env.BREVO_SENDER_NAME = "Souq Test";
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

test("a new code is posted to the Brevo transactional API", async () => {
  mockFetch(() => new Response(JSON.stringify({ messageId: "<1@test>" }), { status: 201 }));

  const result = await sendOtp("ok@test.invalid", "register", "10.0.0.1", "Test User");
  assert.deepEqual(result, { success: true });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(calls[0].init.method, "POST");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers["api-key"], "xkeysib-test-value");
  assert.equal(headers["Content-Type"], "application/json");

  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(body.sender, { name: "Souq Test", email: "no-reply@test.invalid" });
  assert.deepEqual(body.to, [{ email: "ok@test.invalid", name: "Test User" }]);
  assert.ok(body.subject);
  assert.match(body.htmlContent, /\b\d{6}\b/, "the email carries the six-digit code");

  const stored = db.prepare("SELECT otp_hash FROM otp_codes WHERE email = ?").get("ok@test.invalid") as any;
  assert.ok(stored.otp_hash, "the code is stored hashed");
  assert.doesNotMatch(body.htmlContent, new RegExp(stored.otp_hash.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("a rejected API key is reported as a failed send without leaking Brevo's reply", async () => {
  mockFetch(() => new Response(JSON.stringify({ message: "Key not found", code: "unauthorized" }), { status: 401 }));

  const result = await sendOtp("denied@test.invalid", "register", "10.0.0.2");
  assert.equal(result.success, false);
  assert.equal(result.error, "Failed to send verification email. Please try again.");
  assert.doesNotMatch(String(result.error), /Key not found|unauthorized|401/);
  assert.equal(calls.length, 1);
});

test("Brevo validation and server errors fail the send", async () => {
  for (const [i, status] of [400, 500].entries()) {
    mockFetch(() => new Response("{}", { status }));
    const result = await sendOtp(`status${status}@test.invalid`, "forgot_password", `10.0.1.${i}`);
    assert.equal(result.success, false, `status ${status}`);
  }
});

test("a network failure fails the send instead of throwing", async () => {
  mockFetch(() => {
    throw new TypeError("fetch failed");
  });
  const result = await sendOtp("offline@test.invalid", "register", "10.0.0.3");
  assert.equal(result.success, false);
});
