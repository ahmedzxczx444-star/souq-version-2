// Website API client: a failed request must never look like a successful one,
// and the visitor sees the server's own reason or a plain connection message.
// fetch and localStorage are replaced, so this needs no browser and no server.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
};

const { api } = await import("../src/services/api");
const { uploadImages } = await import("../src/services/imageUpload");

const realFetch = globalThis.fetch;
let sent: RequestInit[] = [];
function respond(status: number, body: unknown) {
  globalThis.fetch = (async (_url: any, init: any) => {
    sent.push(init || {});
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
}

beforeEach(() => {
  sent = [];
  store.clear();
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function failure(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  return assert.fail("the call should have failed");
}

test("a refused request fails with the server's message and status", async () => {
  store.set("token", "t1");
  const requests: [string, () => Promise<unknown>][] = [
    ["create listing", () => api.cars.create({})],
    ["edit listing", () => api.cars.update(1, {})],
    ["open listing", () => api.cars.getById(1)],
    ["all listings", () => api.cars.getAll()],
    ["open dealer", () => api.dealers.getById(1)],
    ["edit profile", () => api.dealers.updateProfile({})],
    ["post reel", () => api.reels.create({})],
    ["like reel", () => api.reels.like(1)],
    ["favourites", () => api.favorites.getAll()],
    ["toggle favourite", () => api.favorites.toggle(1)],
    ["read notification", () => api.notifications.markAsRead(1)],
    ["sign out everywhere", () => api.auth.logoutAll()],
    ["admin: suspend", () => api.admin.suspendDealer(1)],
    ["admin: show listing again", () => api.admin.unhideCar(1)],
    ["admin: resolve report", () => api.admin.resolveReport(1, "dismissed")],
    ["upload photos", () => uploadImages([])],
  ];
  for (const [name, call] of requests) {
    respond(403, { error: "Your account is pending approval" });
    const error = await failure(call());
    assert.equal(error.message, "Your account is pending approval", name);
    assert.equal(error.status, 403, name);
  }
});

test("server faults and connection failures never show technical details", async () => {
  store.set("lang", "en");
  respond(500, { error: "SQLITE_ERROR: no such column" });
  assert.equal((await failure(api.cars.getAll())).message, "Something went wrong. Please try again shortly.");
  respond(502, "<html>Bad gateway</html>");
  assert.equal((await failure(api.cars.getAll())).message, "Something went wrong. Please try again shortly.");

  globalThis.fetch = (async () => {
    throw new TypeError("Failed to fetch");
  }) as typeof fetch;
  const offline = await failure(api.cars.getAll());
  assert.match(offline.message, /^Could not reach the server/);
  assert.equal(offline.status, 0);
  store.set("lang", "ar");
  assert.match((await failure(api.auth.login({}))).message, /^تعذر الاتصال بالخادم/);
});

test("only a rejection of the current session signs the visitor out", async () => {
  const events: string[] = [];
  (globalThis as any).dispatchEvent = (e: Event) => events.push(e.type) > 0;
  try {
    store.set("token", "current");
    respond(401, { error: "Invalid or expired token" });
    await failure(api.favorites.getAll());
    assert.deepEqual(events, ["session-expired"]);

    // A wrong password (no session sent) is not an ended session.
    events.length = 0;
    await failure(api.auth.login({ email: "a@b.invalid", password: "wrong" }));
    assert.deepEqual(events, []);

    // A late answer for a token that has since been replaced changes nothing.
    globalThis.fetch = (async () => {
      store.set("token", "renewed");
      return new Response("{}", { status: 401 });
    }) as typeof fetch;
    await failure(api.notifications.getAll());
    assert.deepEqual(events, []);

    respond(401, {});
    assert.equal(await api.auth.refreshSession(), "expired");
    assert.deepEqual(events, ["session-expired"]);
  } finally {
    delete (globalThis as any).dispatchEvent;
  }
});

test("the reels list says who is asking, so likes show correctly", async () => {
  store.set("token", "t1");
  respond(200, []);
  await api.reels.getAll();
  assert.equal((sent[0].headers as Record<string, string>).Authorization, "Bearer t1");
});
