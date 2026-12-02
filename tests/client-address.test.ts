// Limits are counted per visitor, also behind Railway's changing proxies
// (services/clientAddress.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import { after, describe, test } from "node:test";
import express from "express";
import rateLimit from "express-rate-limit";
import { loadConfig } from "../config";
import { parseAddress, useClientAddress } from "../services/clientAddress";
import { api, startTestServer, TestServer } from "./helpers";

const closers: (() => unknown)[] = [];
after(async () => {
  for (const close of closers) await close();
});

/** Two requests a minute per visitor, behind "trust proxy = 1" like production. */
async function limited(header: string | undefined) {
  const app = express();
  app.set("trust proxy", 1);
  useClientAddress(app, header);
  app.use(rateLimit({ windowMs: 60_000, max: 2, standardHeaders: true, legacyHeaders: false }));
  app.get("/", (req, res) => void res.json({ ip: req.ip }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  closers.push(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  /** A request as Railway passes it on: through one of its own machines (`hop`). */
  return async (visitor: string, hop: string, extra: Record<string, string> = {}) => {
    const res = await fetch(url, { headers: { "X-Forwarded-For": `${visitor}, ${hop}`, "X-Real-IP": visitor, ...extra } });
    return { status: res.status, ip: res.status === 200 ? (await res.json()).ip : null };
  };
}

describe("rate limits behind Railway", () => {
  test("the problem: without the header, strangers share a proxy's limit and one visitor counts as several", async () => {
    const send = await limited(undefined);
    assert.equal((await send("198.51.100.1", "100.64.0.1")).ip, "100.64.0.1", "Railway's machine, not the visitor");
    await send("198.51.100.2", "100.64.0.1");
    assert.equal((await send("198.51.100.3", "100.64.0.1")).status, 429, "a third person is locked out");
    assert.equal((await send("198.51.100.1", "100.64.0.2")).status, 200, "the first person gets a new limit through another machine");
  });

  test("with the header, every visitor has their own limit, whichever machine they come through", async () => {
    const send = await limited("x-real-ip");
    for (const visitor of ["198.51.100.1", "198.51.100.2", "198.51.100.3", "2001:db8:1::1", "2001:db8:2::1"]) {
      assert.deepEqual(await send(visitor, "100.64.0.1"), { status: 200, ip: visitor });
      assert.equal((await send(visitor, "100.64.0.2")).status, 200);
      assert.equal((await send(visitor, "100.64.0.3")).status, 429, `${visitor} cannot get a new limit through another machine`);
    }
  });

  test("a missing or invalid header falls back to Express, and only one plain address is accepted", async () => {
    const send = await limited("x-real-ip");
    for (const [i, bad] of ["", "unknown", "198.51.100.9, 198.51.100.8", "<script>"].entries()) {
      assert.equal((await send("198.51.100.1", `100.64.1.${i + 1}`, { "X-Real-IP": bad })).ip, `100.64.1.${i + 1}`, JSON.stringify(bad));
    }
    assert.equal(parseAddress(" ::FFFF:198.51.100.7 "), "198.51.100.7");
    assert.equal(parseAddress("2001:DB8::1"), "2001:db8::1");
    for (const bad of [undefined, ["198.51.100.1", "198.51.100.2"], "198.51.100.256", "198.51.100.1:80", "localhost"]) assert.equal(parseAddress(bad), null);
  });
});

test("the header is believed on Railway only, and can be turned off there", () => {
  const base = {
    NODE_ENV: "production", JWT_SECRET: "k".repeat(16) + "9f3b7a1c5d2e8f4a6b0c", BREVO_API_KEY: "xkeysib-test-value", BREVO_SENDER_EMAIL: "no-reply@example.com",
  };
  const railway = {
    ...base, RAILWAY_PROJECT_ID: "p", RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_VOLUME_MOUNT_PATH: "/data", DATABASE_PATH: "/data/automarket.db", UPLOADS_DIR: "/data/uploads",
  };
  const header = (env: Record<string, string>) => loadConfig(env as NodeJS.ProcessEnv, "/app").clientIpHeader;
  assert.equal(header(base), undefined);
  assert.equal(header(railway), "x-real-ip");
  assert.equal(header({ ...railway, CLIENT_IP_HEADER: "none" }), undefined);
  assert.equal(header({ ...base, CLIENT_IP_HEADER: "X-Real-IP" }), "x-real-ip");
  const wrong = loadConfig({ ...railway, CLIENT_IP_HEADER: "x-anything" } as NodeJS.ProcessEnv, "/app");
  assert.equal(wrong.clientIpHeader, "x-real-ip", "a mistake keeps the safe default");
  assert.match(wrong.warnings.join(), /CLIENT_IP_HEADER/);
});

describe("on the real server", () => {
  let server: TestServer;
  const signIn = (ip: string) => fetch(`${server.baseUrl}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Real-IP": ip }, body: "{}",
  }).then((r) => r.status);

  test("one visitor's attempts never use up another's; elsewhere a made-up header changes nothing", async () => {
    server = await startTestServer({ env: { CLIENT_IP_HEADER: "x-real-ip", AUTH_RATE_LIMIT_MAX: "5" } });
    const dir = server.dir;
    for (let i = 0; i < 5; i++) assert.equal(await signIn("198.51.100.1"), 400);
    assert.equal(await signIn("198.51.100.1"), 429);
    assert.equal(await signIn("198.51.100.2"), 400);
    await server.stop();

    server = await startTestServer({ dir, env: { AUTH_RATE_LIMIT_MAX: "5" } });
    for (let i = 0; i < 5; i++) assert.equal(await signIn(`198.51.100.${i + 10}`), 400);
    assert.equal(await signIn("198.51.100.99"), 429, "a made-up header cannot get a new limit");
    assert.equal((await api(server, "GET", "/api/health")).status, 200);
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
});
