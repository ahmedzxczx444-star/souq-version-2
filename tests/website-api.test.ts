// Website API client (src/services/api.ts and src/services/imageUpload.ts):
// what the browser sends and keeps. fetch and localStorage are replaced, so
// these run in Node without a browser and without a server.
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
let calls: { url: string; init: RequestInit }[] = [];
function respond(status: number, body: unknown) {
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init: init || {} });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

beforeEach(() => {
  calls = [];
  store.clear();
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("registration sends accept_terms exactly as the form gives it (the server requires the boolean true)", async () => {
  respond(200, { success: true, email: "a@b.invalid", requiresOtpVerification: true });
  await api.auth.register({ email: "a@b.invalid", password: "secret-1", name: "A", role: "user", accept_terms: true });
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(calls[0].url, "/api/auth/register");
  assert.equal(body.accept_terms, true);
});

test("a password change stores the new token the server returns (the old one is revoked)", async () => {
  store.set("token", "old-token");
  respond(200, { success: true, token: "new-token" });
  await api.auth.changePassword({ currentPassword: "a", newPassword: "bbbbbb" });
  assert.equal((calls[0].init.headers as any).Authorization, "Bearer old-token");
  assert.equal(store.get("token"), "new-token");
});

test("a failed password change keeps the current token and reports the server's error", async () => {
  store.set("token", "old-token");
  respond(400, { error: "كلمة المرور الحالية غير صحيحة" });
  await assert.rejects(api.auth.changePassword({ currentPassword: "x", newPassword: "bbbbbb" }), /الحالية/);
  assert.equal(store.get("token"), "old-token");
});

test("session renewal: a fresh token is stored; an ended session is reported; offline changes nothing", async () => {
  store.set("token", "t1");
  respond(200, { token: "t2", user: { id: 1 } });
  assert.equal(await api.auth.refreshSession(), "renewed");
  assert.equal(store.get("token"), "t2");
  assert.equal(calls[0].url, "/api/auth/refresh");

  respond(401, { error: "Invalid or expired token" });
  assert.equal(await api.auth.refreshSession(), "expired");

  globalThis.fetch = (async () => { throw new TypeError("network down"); }) as typeof fetch;
  assert.equal(await api.auth.refreshSession(), "offline");
  assert.equal(store.get("token"), "t2");
});

test("photos are uploaded as files to /api/cars/upload with the session token, and the stored paths come back", async () => {
  store.set("token", "dealer-token");
  respond(200, { images: ["/uploads/cars/car-1.jpg", "/uploads/cars/car-2.png"] });
  const small = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "a.jpg", { type: "image/jpeg" });
  const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "b.png", { type: "image/png" });
  const paths = await uploadImages([small, png]);
  assert.deepEqual(paths, ["/uploads/cars/car-1.jpg", "/uploads/cars/car-2.png"]);
  assert.equal(calls[0].url, "/api/cars/upload");
  assert.equal((calls[0].init.headers as any).Authorization, "Bearer dealer-token");
  const form = calls[0].init.body as FormData;
  assert.deepEqual(form.getAll("images").map((f: any) => f.name), ["a.jpg", "b.png"]);
});

test("an upload the server refuses shows its message", async () => {
  respond(413, { error: "Your media storage is full (500 MB). Delete old listings or reels to free space." });
  const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], "a.jpg", { type: "image/jpeg" });
  await assert.rejects(uploadImages([file]), /storage is full/);
});

test("listings are sent as JSON with the session token", async () => {
  store.set("token", "dealer-token");
  respond(200, { success: true, id: 7 });
  await api.cars.create({ make: "Kia", model: "Rio", year: 2022, price: 600000, images: ["/uploads/cars/car-1.jpg"] });
  assert.equal(calls[0].url, "/api/cars");
  assert.equal(calls[0].init.method, "POST");
  assert.equal((calls[0].init.headers as any).Authorization, "Bearer dealer-token");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)).images, ["/uploads/cars/car-1.jpg"]);
});
