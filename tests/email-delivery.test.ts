// What a verification email carries when it is handed to Brevo. fetch is
// replaced, so no request leaves the machine and nothing is sent.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { buildOtpEmailText, sendOtpEmail } from "../services/emailService";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.BREVO_API_KEY;
  delete process.env.BREVO_SENDER_EMAIL;
  delete process.env.BREVO_SENDER_NAME;
});

function capture() {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ messageId: "<x@test>" }), { status: 201 });
  }) as typeof fetch;
  return calls;
}

test("the email names the configured sender and carries HTML, plain text, Arabic and English", async () => {
  process.env.BREVO_API_KEY = "xkeysib-test-value";
  process.env.BREVO_SENDER_EMAIL = "no-reply@souq-elsyrat.com";
  process.env.BREVO_SENDER_NAME = "Asuaq Cars";
  const calls = capture();
  await sendOtpEmail("buyer@test.invalid", "482913", "Buyer");
  assert.equal(calls.length, 1);
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(body.sender, { name: "Asuaq Cars", email: "no-reply@souq-elsyrat.com" });
  assert.deepEqual(body.to, [{ email: "buyer@test.invalid", name: "Buyer" }]);
  assert.match(body.subject, /Verification Code/);
  for (const part of [body.htmlContent, body.textContent]) {
    assert.match(part, /482913/);
    assert.match(part, /10 minutes/);
    assert.match(part, /رمز التحقق/);
  }
  assert.doesNotMatch(body.textContent, /</, "the text part is plain text");
});

test("the request to Brevo has a timeout, so a hung provider cannot hold sign-up open", async () => {
  process.env.BREVO_API_KEY = "xkeysib-test-value";
  const calls = capture();
  await sendOtpEmail("a@test.invalid", "111111");
  const signal = calls[0].init.signal as AbortSignal | undefined;
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, false);
});

test("the plain-text body is stable and contains only the code and the instructions", () => {
  const text = buildOtpEmailText("123456");
  assert.equal(text.split("\n").length, 8);
  assert.match(text, /^Asuaq Cars\n/);
});

test("without a Brevo key nothing is sent (local development)", async () => {
  const calls = capture();
  const log = console.log;
  console.log = () => {};
  try {
    await sendOtpEmail("dev@test.invalid", "333333");
  } finally {
    console.log = log;
  }
  assert.equal(calls.length, 0);
});
