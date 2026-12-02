// Regression tests for the fixes from the pre-launch audit (issue ids in each
// describe). Real server process, throwaway database, no email sent.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import bcrypt from "bcryptjs";
import {
  adminToken,
  api,
  createCar,
  createDealer,
  createUser,
  login,
  MP4_BYTES,
  placedImage,
  PNG_BYTES,
  startTestServer,
  TestServer,
  withDb,
} from "./helpers";

let server: TestServer;

before(async () => {
  // A tiny per-dealer quota (about 20 KB) so the quota can be reached with small files.
  server = await startTestServer({ env: { UPLOAD_QUOTA_MB_PER_DEALER: "0.02" } });
});

after(async () => {
  await server.stop();
});

function plantOtp(email: string, purpose: string, code: string) {
  withDb(server, (db) => {
    db.prepare("DELETE FROM otp_codes WHERE email = ? AND purpose = ?").run(email, purpose);
    db.prepare(
      "INSERT INTO otp_codes (email, purpose, otp_hash, otp_expires_at, otp_attempts, otp_resend_count, last_sent_at) VALUES (?, ?, ?, ?, 0, 0, ?)"
    ).run(email, purpose, bcrypt.hashSync(code, 4), new Date(Date.now() + 600_000).toISOString(), new Date(Date.now() - 120_000).toISOString());
  });
}

const otpRows = (email: string) =>
  withDb(server, (db) => (db.prepare("SELECT COUNT(*) c FROM otp_codes WHERE email = ?").get(email) as { c: number }).c);

describe("F-00: an administrator's password cannot be reset by email", () => {
  test("forgot-password and send-otp answer like an unknown address and send nothing", async () => {
    const unknown = await api(server, "POST", "/api/auth/forgot-password", { body: { email: "nobody@souq-test.invalid" } });
    const admin = await api(server, "POST", "/api/auth/forgot-password", { body: { email: server.adminEmail } });
    assert.equal(admin.status, unknown.status);
    assert.deepEqual(admin.json, unknown.json);

    for (const route of ["/api/auth/send-otp", "/api/auth/resend-otp"]) {
      const res = await api(server, "POST", route, { body: { email: server.adminEmail, purpose: "forgot_password" } });
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { success: true });
    }
    assert.equal(otpRows(server.adminEmail), 0, "no code was created for the administrator");
  });

  test("reset-password refuses the administrator even with a valid code, and the password stays", async () => {
    plantOtp(server.adminEmail, "forgot_password", "246810");
    const res = await api(server, "POST", "/api/auth/reset-password", {
      body: { email: server.adminEmail, otp: "246810", password: "attacker-chosen-password" },
    });
    assert.equal(res.status, 400);
    assert.doesNotMatch(JSON.stringify(res.json), /admin/i, "the answer does not reveal an administrator");
    assert.equal((await login(server, server.adminEmail, "attacker-chosen-password")).status, 401);
    assert.equal((await login(server, server.adminEmail, server.adminPassword)).status, 200);
  });

  test("ordinary accounts still reset by email", async () => {
    const user = createUser(server);
    assert.equal((await api(server, "POST", "/api/auth/forgot-password", { body: { email: user.email } })).status, 200);
    assert.equal(otpRows(user.email), 1, "a code was created for the user");
    plantOtp(user.email, "forgot_password", "135790");
    const res = await api(server, "POST", "/api/auth/reset-password", { body: { email: user.email, otp: "135790", password: "a-brand-new-password" } });
    assert.equal(res.status, 200);
    assert.equal((await login(server, user.email, "a-brand-new-password")).status, 200);
  });

  test("no response carries a password hash", async () => {
    const token = await adminToken(server);
    for (const route of ["/api/auth/me", "/api/admin/users"]) {
      const res = await api(server, "GET", route, { token });
      assert.equal(res.status, 200);
      assert.doesNotMatch(JSON.stringify(res.json), /\$2[aby]\$/, `${route} must not include bcrypt hashes`);
    }
  });
});

// ---------------------------------------------------------------- uploads ---

async function uploadFiles(route: string, field: string, files: Array<{ name: string; type: string; data: Buffer }>, token?: string) {
  const form = new FormData();
  for (const f of files) form.append(field, new Blob([f.data], { type: f.type }), f.name);
  const res = await fetch(server.baseUrl + route, { method: "POST", headers: token ? { Authorization: `Bearer ${token}` } : {}, body: form });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = { nonJson: text.slice(0, 120) }; }
  return { status: res.status, json };
}

const filesIn = (sub: string) => {
  const dir = path.join(server.dir, "uploads", sub);
  return fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
};
const tokenOf = async (account: { email: string; password: string }) => (await login(server, account.email, account.password)).json.token as string;
const png = { name: "photo.png", type: "image/png", data: PNG_BYTES };
const mp4 = { name: "clip.mp4", type: "video/mp4", data: MP4_BYTES };

describe("F-02 / F-18: uploads are checked before and after storing, and refusals leave no file", () => {
  test("no session, buyers, and rejected showrooms cannot store anything", async () => {
    const buyer = await tokenOf(createUser(server));
    const rejected = await tokenOf(createDealer(server, "rejected"));
    const before = { reels: filesIn("reels"), cars: filesIn("cars") };
    const big = { name: "big.mp4", type: "video/mp4", data: Buffer.concat([MP4_BYTES, Buffer.alloc(1024 * 1024)]) };

    assert.equal((await uploadFiles("/api/reels/upload", "video", [mp4])).status, 401);
    assert.equal((await uploadFiles("/api/reels/upload", "video", [big], buyer)).status, 403);
    assert.equal((await uploadFiles("/api/cars/upload", "images", [png], buyer)).status, 403);
    assert.equal((await uploadFiles("/api/reels/upload", "video", [mp4], rejected)).status, 403);
    assert.deepEqual({ reels: filesIn("reels"), cars: filesIn("cars") }, before, "nothing was written for refused requests");
  });

  test("a showroom awaiting approval may upload (logo, first photos)", async () => {
    const pending = await tokenOf(createDealer(server, "pending"));
    const res = await uploadFiles("/api/cars/upload", "images", [png], pending);
    assert.equal(res.status, 200);
    assert.match(res.json.images[0], /^\/uploads\/cars\/car-.+\.png$/);
  });

  test("the stored name never takes the client's extension: an HTML file sent as a PNG is refused", async () => {
    const token = await tokenOf(createDealer(server, "active"));
    const before = filesIn("cars");
    const html = { name: "x.html", type: "image/png", data: Buffer.from("<script>alert(document.domain)</script>") };
    const res = await uploadFiles("/api/cars/upload", "images", [html], token);
    assert.equal(res.status, 400);
    assert.equal(filesIn("cars"), before, "the rejected file was removed");

    // A real PNG named .html is stored as .png and served as an image.
    const disguisedName = await uploadFiles("/api/cars/upload", "images", [{ ...png, name: "x.html" }], token);
    assert.equal(disguisedName.status, 200);
    assert.match(disguisedName.json.images[0], /\.png$/);
    const served = await fetch(server.baseUrl + disguisedName.json.images[0]);
    assert.equal(served.headers.get("content-type"), "image/png");
  });

  test("a video whose bytes are not a video is refused and removed", async () => {
    const token = await tokenOf(createDealer(server, "active"));
    const before = filesIn("reels");
    const fake = await uploadFiles("/api/reels/upload", "video", [{ name: "clip.mp4", type: "video/mp4", data: Buffer.from("not really a video") }], token);
    assert.equal(fake.status, 400);
    assert.equal(filesIn("reels"), before);
  });

  test("over the dealer's quota: refused, and nothing is left behind", async () => {
    const token = await tokenOf(createDealer(server, "active"));
    const before = filesIn("cars");
    const large = { name: "large.png", type: "image/png", data: Buffer.concat([PNG_BYTES, Buffer.alloc(30 * 1024)]) };
    const res = await uploadFiles("/api/cars/upload", "images", [large], token);
    assert.equal(res.status, 413);
    assert.match(res.json.error, /storage is full/);
    assert.equal(filesIn("cars"), before);
  });

  test("an interrupted upload leaves no file", async () => {
    const token = await tokenOf(createDealer(server, "active"));
    const before = filesIn("reels");
    const boundary = "----asuaq-interrupted";
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="video"; filename="clip.mp4"\r\nContent-Type: video/mp4\r\n\r\n`;
    await new Promise<void>((resolve) => {
      const url = new URL(server.baseUrl + "/api/reels/upload");
      const req = http.request({
        hostname: url.hostname, port: url.port, path: url.pathname, method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/form-data; boundary=${boundary}`, "Content-Length": 15_000 },
      });
      req.on("error", () => resolve());
      req.on("close", () => resolve());
      req.write(head);
      req.write(Buffer.concat([MP4_BYTES, Buffer.alloc(4096)]));
      setTimeout(() => req.destroy(), 300);
    });
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(filesIn("reels"), before);
  });

  test("a listing can use only its own dealer's uploads, never another site's address or javascript:", async () => {
    const ownerToken = await tokenOf(createDealer(server, "active"));
    const otherToken = await tokenOf(createDealer(server, "active"));
    const theirs = (await uploadFiles("/api/cars/upload", "images", [png], otherToken)).json.images[0];
    const body = (images: unknown) => ({ make: "Kia", model: "Rio", year: 2022, price: 600000, images });
    for (const images of [[theirs], ["javascript:alert(1)"], ["https://tracker.example/pixel.gif"], [{ url: "x" }], "not-a-list"]) {
      assert.equal((await api(server, "POST", "/api/cars", { token: ownerToken, body: body(images) })).status, 400, JSON.stringify(images));
    }
  });

  test("an inline image from the website is stored as a file; deleting the listing deletes the file", async () => {
    const token = await tokenOf(createDealer(server, "active"));
    const dataUrl = `data:image/png;base64,${PNG_BYTES.toString("base64")}`;
    const created = await api(server, "POST", "/api/cars", { token, body: { make: "Kia", model: "Picanto", year: 2021, price: 450000, images: [dataUrl] } });
    assert.equal(created.status, 200);
    const stored = (await api(server, "GET", `/api/cars/${created.json.id}`)).json.images[0];
    assert.match(stored, /^\/uploads\/cars\/car-.+\.png$/);
    const file = path.join(server.dir, "uploads", "cars", path.basename(stored));
    assert.ok(fs.existsSync(file));
    assert.equal((await api(server, "DELETE", `/api/cars/${created.json.id}`, { token })).status, 200);
    assert.equal(fs.existsSync(file), false, "the photo went with the listing");
  });
});

// -------------------------------------------------------------- validation ---

describe("F-10 / F-15: car listings are validated on the server; refusals cost no cooldown", () => {
  test("bad numbers and types are refused with a clear message; digit strings are stored as numbers", async () => {
    const token = await tokenOf(createDealer(server, "active"));
    const base = { make: "Hyundai", model: "Elantra", year: 2020, price: 700000, mileage: 50000, images: [placedImage(server)] };
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ year: "abc" }, /Year/], [{ year: 1800 }, /Year/], [{ year: 2020.5 }, /Year/],
      [{ price: "not-a-number" }, /Price/], [{ price: -5 }, /Price/], [{ price: 0 }, /Price/],
      [{ mileage: "lots" }, /Mileage/], [{ make: "" }, /Make/], [{ make: { a: 1 } }, /Make/],
      [{ description: "x".repeat(5001) }, /Description/],
    ];
    for (const [change, message] of cases) {
      const res = await api(server, "POST", "/api/cars", { token, body: { ...base, ...change } });
      assert.equal(res.status, 400, JSON.stringify(change));
      assert.match(res.json.error, message);
    }
    const ok = await api(server, "POST", "/api/cars", { token, body: { ...base, year: "2020", price: "700000", mileage: null } });
    assert.equal(ok.status, 200, "the refused requests did not start the 10-second cooldown");
    const row = withDb(server, (db) => db.prepare("SELECT typeof(year) y, typeof(price) p, mileage FROM cars WHERE id = ?").get(ok.json.id)) as any;
    assert.deepEqual({ ...row }, { y: "integer", p: "integer", mileage: null });
    const again = await api(server, "POST", "/api/cars", { token, body: base });
    assert.equal(again.status, 429, "a successful listing still starts the cooldown");
  });
});

// --------------------------------------------------------------- sessions ---

describe("F-09: changing the password ends the other sessions", () => {
  test("other devices are signed out; this device continues with the returned token", async () => {
    const user = createUser(server);
    const phone = (await login(server, user.email, user.password)).json.token;
    const laptop = (await login(server, user.email, user.password)).json.token;
    const changed = await api(server, "POST", "/api/auth/change-password", { token: phone, body: { currentPassword: user.password, newPassword: "changed-password-1" } });
    assert.equal(changed.status, 200);
    assert.equal(typeof changed.json.token, "string");
    assert.equal((await api(server, "GET", "/api/auth/me", { token: laptop })).status, 401);
    assert.equal((await api(server, "GET", "/api/auth/me", { token: phone })).status, 401, "the old token of this device ends too");
    assert.equal((await api(server, "GET", "/api/auth/me", { token: changed.json.token })).status, 200);
    assert.equal((await login(server, user.email, "changed-password-1")).status, 200);
  });
});

// ----------------------------------------------------------- admin deletes ---

describe("F-06 / F-08: admin deletion is complete or does nothing", () => {
  test("deleting a dealer with a listing, a reel, a follower and a favourite closes it completely", async () => {
    const admin = await adminToken(server);
    const dealer = createDealer(server, "active");
    const token = await tokenOf(dealer);
    const carId = createCar(server, dealer.dealerId);
    const video = await uploadFiles("/api/reels/upload", "video", [mp4], token);
    assert.equal((await api(server, "POST", "/api/reels", { token, body: { video_url: video.json.video_url, car_id: carId } })).status, 200);
    const fan = await tokenOf(createUser(server));
    await api(server, "POST", `/api/dealers/${dealer.dealerId}/follow`, { token: fan });
    await api(server, "POST", `/api/favorites/${carId}`, { token: fan });
    const videoFile = path.join(server.dir, "uploads", "reels", path.basename(video.json.video_url));

    const res = await api(server, "DELETE", `/api/admin/dealers/${dealer.dealerId}`, { token: admin });
    assert.equal(res.status, 200);
    assert.equal((await api(server, "GET", `/api/dealers/${dealer.dealerId}`)).status, 404);
    assert.equal((await api(server, "GET", `/api/cars/${carId}`)).status, 404);
    assert.equal((await login(server, dealer.email, dealer.password)).status, 401);
    assert.equal(fs.existsSync(videoFile), false);
    const left = withDb(server, (db) => db.prepare(
      "SELECT (SELECT COUNT(*) FROM dealer_follows WHERE dealer_id = ?) f, (SELECT COUNT(*) FROM reels WHERE dealer_id = ?) r, (SELECT COUNT(*) FROM favorites WHERE car_id = ?) fav"
    ).get(dealer.dealerId, dealer.dealerId, carId)) as any;
    assert.deepEqual({ ...left }, { f: 0, r: 0, fav: 0 });
    assert.equal((await api(server, "GET", "/api/admin/dealers", { token: admin })).json.some((d: any) => d.id === dealer.dealerId), false);
    assert.equal((await api(server, "DELETE", `/api/admin/dealers/${dealer.dealerId}`, { token: admin })).status, 404, "a second delete is a 404");
  });

  test("a failing step rolls the whole dealer deletion back", async () => {
    const admin = await adminToken(server);
    const dealer = createDealer(server, "active");
    const carId = createCar(server, dealer.dealerId);
    const fan = await tokenOf(createUser(server));
    await api(server, "POST", `/api/dealers/${dealer.dealerId}/follow`, { token: fan });
    // Make one step of the erasure fail inside the transaction.
    withDb(server, (db) => db.exec("CREATE TRIGGER fail_erasure BEFORE DELETE ON dealer_ratings BEGIN SELECT RAISE(ABORT, 'forced failure'); END"));
    withDb(server, (db) => db.prepare("INSERT INTO dealer_ratings (dealer_id, user_id, rating_value) VALUES (?, ?, 5)").run(dealer.dealerId, createUser(server).id));
    try {
      const res = await api(server, "DELETE", `/api/admin/dealers/${dealer.dealerId}`, { token: admin });
      assert.equal(res.status, 500);
    } finally {
      withDb(server, (db) => db.exec("DROP TRIGGER fail_erasure"));
    }
    const state = withDb(server, (db) => db.prepare(
      "SELECT (SELECT status FROM dealers WHERE id = ?) s, (SELECT COUNT(*) FROM dealer_follows WHERE dealer_id = ?) f, (SELECT status FROM cars WHERE id = ?) c"
    ).get(dealer.dealerId, dealer.dealerId, carId)) as any;
    assert.deepEqual({ ...state }, { s: "active", f: 1, c: "available" }, "nothing was half-deleted");
  });

  test("deleting a user with history and favourites works and keeps the history", async () => {
    const admin = await adminToken(server);
    const user = createUser(server);
    const token = await tokenOf(user); // writes a "Successful login" activity row
    const carId = createCar(server, createDealer(server, "active").dealerId);
    await api(server, "POST", `/api/favorites/${carId}`, { token });
    const res = await api(server, "DELETE", `/api/admin/users/${user.id}`, { token: admin });
    assert.equal(res.status, 200);
    assert.equal((await login(server, user.email, user.password)).status, 401);
    assert.equal((await api(server, "GET", "/api/auth/me", { token })).status, 401);
    const activity = withDb(server, (db) => (db.prepare("SELECT COUNT(*) c FROM activity_log WHERE user_id = ?").get(user.id) as any).c);
    assert.ok(activity > 0, "the activity history is kept (anonymised), not broken");
  });

  test("administrators cannot be deleted", async () => {
    const admin = await adminToken(server);
    const adminId = withDb(server, (db) => (db.prepare("SELECT id FROM users WHERE role = 'super_admin'").get() as any).id);
    assert.equal((await api(server, "DELETE", `/api/admin/users/${adminId}`, { token: admin })).status, 400);
  });
});

// ------------------------------------------------------------------- small ---

describe("F-07, F-14, F-16: small fixes", () => {
  test("WebSocket upgrades are not accepted (no WebSocket server)", async () => {
    const status = await new Promise<number>((resolve) => {
      const url = new URL(server.baseUrl);
      const req = http.request({
        hostname: url.hostname, port: url.port, path: "/",
        headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" },
      });
      req.on("upgrade", (_res, socket) => { socket.destroy(); resolve(101); });
      req.on("response", (res) => { res.resume(); resolve(res.statusCode || 0); });
      req.on("error", () => resolve(0));
      req.end();
    });
    assert.notEqual(status, 101);
  });

  test("following a dealer or liking a reel that does not exist is a 404, not a server error", async () => {
    const token = await tokenOf(createUser(server));
    for (const url of ["/api/dealers/999999/follow", "/api/dealers/abc/follow", "/api/reels/999999/like", "/api/reels/abc/like"]) {
      assert.equal((await api(server, "POST", url, { token })).status, 404, url);
    }
  });

  test("rating a dealer that does not exist is a 404; ratings are whole numbers 1-5", async () => {
    const token = await tokenOf(createUser(server));
    assert.equal((await api(server, "POST", "/api/dealers/999999/rate", { token, body: { rating: 5 } })).status, 404);
    const dealer = createDealer(server, "active");
    assert.equal((await api(server, "POST", `/api/dealers/${dealer.dealerId}/rate`, { token, body: { rating: 4.5 } })).status, 400);
    assert.equal((await api(server, "POST", `/api/dealers/${dealer.dealerId}/rate`, { token, body: { rating: 4 } })).status, 200);
  });

  test("unknown API and upload addresses are JSON 404s, not the website page", async () => {
    for (const route of ["/api/does-not-exist", "/api/cars/1/nothing-here", "/uploads/cars/missing.png"]) {
      const res = await api(server, "GET", route);
      assert.equal(res.status, 404, route);
      assert.deepEqual(res.json, { error: "Not found" });
    }
  });
});

describe("F-01 / F-11: verification codes go only where a flow needs them", () => {
  test("no sign-up code for an address without a pending registration, and no change-email codes", async () => {
    const stranger = "never-registered@souq-test.invalid";
    const res = await api(server, "POST", "/api/auth/send-otp", { body: { email: stranger, purpose: "register" } });
    assert.equal(res.status, 200, "same answer as a real send: no account enumeration");
    assert.equal(otpRows(stranger), 0, "nothing was sent");
    const change = await api(server, "POST", "/api/auth/send-otp", { body: { email: stranger, purpose: "change_email" } });
    assert.equal(change.status, 400);
    assert.equal(otpRows(stranger), 0);
  });

  test("a pending registration still receives its code", async () => {
    const pending = createUser(server, { verified: 0 });
    const res = await api(server, "POST", "/api/auth/send-otp", { body: { email: pending.email, purpose: "register" } });
    assert.equal(res.status, 200);
    assert.equal(otpRows(pending.email), 1);
  });
});

describe("O-01: 7-day sessions, renewed by the clients", () => {
  test("a valid token is swapped for a fresh one; an ended session cannot be renewed", async () => {
    const user = createUser(server);
    const token = (await login(server, user.email, user.password)).json.token;
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    assert.equal(claims.exp - claims.iat, 7 * 24 * 3600);

    const renewed = await api(server, "POST", "/api/auth/refresh", { token });
    assert.equal(renewed.status, 200);
    assert.equal(typeof renewed.json.token, "string");
    assert.equal(renewed.json.user.id, user.id);
    assert.equal((await api(server, "GET", "/api/auth/me", { token: renewed.json.token })).status, 200);

    assert.equal((await api(server, "POST", "/api/auth/logout-all", { token: renewed.json.token })).status, 200);
    assert.equal((await api(server, "POST", "/api/auth/refresh", { token: renewed.json.token })).status, 401, "logout-all cannot be undone by renewing");
    assert.equal((await api(server, "POST", "/api/auth/refresh")).status, 401);
  });
});

describe("A6: AI search is limited per IP and per message", () => {
  test("valid requests work (rule-based fallback without Gemini); empty, non-text and over-long messages are refused; the 11th request in a minute gets 429", async () => {
    const ok = await api(server, "POST", "/api/ai-search/chat", { body: { message: "Toyota", history: [] } });
    assert.equal(ok.status, 200);
    assert.ok(typeof ok.json.text === "string" || Array.isArray(ok.json.cars), "a search answer came back");

    const smart = await api(server, "POST", "/api/smart-search/chat", { body: { message: "Kia", history: [] } });
    assert.equal(smart.status, 200);

    assert.equal((await api(server, "POST", "/api/ai-search/chat", { body: { message: "   " } })).status, 400);
    assert.equal((await api(server, "POST", "/api/ai-search/chat", { body: { message: { a: 1 } } })).status, 400);
    const long = await api(server, "POST", "/api/smart-search/chat", { body: { message: "x".repeat(501) } });
    assert.equal(long.status, 400);
    assert.match(long.json.error, /500/);
    assert.equal((await api(server, "POST", "/api/ai-search/chat", { body: { message: "y".repeat(500) } })).status, 200, "exactly 500 characters is accepted");

    // 6 requests so far in this minute (both endpoints share the limit of 10).
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await api(server, "POST", "/api/ai-search/chat", { body: { message: "BMW" } })).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 429]);
    const limited = await api(server, "POST", "/api/smart-search/chat", { body: { message: "BMW" } });
    assert.equal(limited.status, 429);
    assert.ok(limited.json.error);
  });
});
