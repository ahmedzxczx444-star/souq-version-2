// Encrypted backups in Cloudflare R2. "R2" is a storage server on this
// computer that checks every request's signature, as the real one does.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import Database from "better-sqlite3";
import { loadConfig } from "../config";
import { listAll, restoreTo } from "../ops/r2/r2-backups";
import { automaticBackupRoot, createBackup, createBackupSchedule, listBackups } from "../services/backup";
import { archiveSize, encryptedArchive, extractArchive, isSafeName, listEntries, parseBackupKey } from "../services/backupArchive";
import { createObjectStore, ObjectStore, signRequest } from "../services/objectStore";
import { backupDay, createR2Schedule, dueKinds, keyOf, pruneStored, R2_LATE_MS, uploadBackup, verifiedBackups } from "../services/r2Backup";
import { makeTempDir, startTestServer } from "./helpers";

const { restoreTest } = (await import("../ops/offsite/restore-test.mjs" as string)) as any;

const KEY = crypto.randomBytes(32);
const CREDENTIALS = { bucket: "asuaq-backups", accessKeyId: "test-access-key", secretAccessKey: "test-secret-key" };
const DAY = 24 * 60 * 60 * 1000;
const dirs: string[] = [];
const tempDir = () => {
  const dir = makeTempDir();
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

// ---------------------------------------------------------------------------
// A small S3 server: PUT, GET, DELETE and ListObjectsV2 (two objects a page).
const objects = new Map<string, { data: Buffer; modified: Date }>();
const requests: string[] = [];
/** Lets a test make one kind of request fail or lie. */
let intercept: ((method: string, key: string, res: http.ServerResponse) => boolean) | null = null;
let endpoint = "";
const r2 = http.createServer((req, res) => {
  const url = new URL(req.url!, "http://localhost");
  const key = decodeURIComponent(url.pathname).replace(`/${CREDENTIALS.bucket}`, "").replace(/^\//, "");
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    requests.push(`${req.method} ${key || "list " + url.searchParams.get("prefix")}`);
    const headers = Object.fromEntries(["host", "x-amz-content-sha256", "x-amz-date"].map((h) => [h, String(req.headers[h])]));
    const payloadHash = headers["x-amz-content-sha256"];
    const expected = signRequest({
      method: req.method!, path: url.pathname, query: Object.fromEntries(url.searchParams), headers, payloadHash, region: "auto", ...CREDENTIALS,
    });
    const bodyMatches = payloadHash === "UNSIGNED-PAYLOAD" || payloadHash === crypto.createHash("sha256").update(body).digest("hex");
    if (req.headers.authorization !== expected || !bodyMatches) {
      return void res.writeHead(403).end("<Error><Code>SignatureDoesNotMatch</Code><Message>test-secret-key</Message></Error>");
    }
    if (intercept?.(req.method!, key, res)) return;
    if (req.method === "PUT") {
      assert.equal(Number(req.headers["content-length"]), body.length);
      objects.set(key, { data: body, modified: new Date() });
      return void res.writeHead(200).end();
    }
    if (req.method === "DELETE") {
      objects.delete(key);
      return void res.writeHead(204).end();
    }
    if (key) {
      const found = objects.get(key);
      return found ? void res.writeHead(200).end(found.data) : void res.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>");
    }
    const names = [...objects.keys()].filter((k) => k.startsWith(url.searchParams.get("prefix")!)).sort();
    const from = Number(url.searchParams.get("continuation-token") || 0);
    const page = names.slice(from, from + 2);
    const more = from + 2 < names.length;
    res.writeHead(200).end(
      `<?xml version="1.0"?><ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ""}` +
        page.map((k) => `<Contents><Key>${k}</Key><LastModified>${objects.get(k)!.modified.toISOString()}</LastModified><Size>${objects.get(k)!.data.length}</Size></Contents>`).join("") +
        "</ListBucketResult>"
    );
  });
});
before(async () => {
  await new Promise<void>((resolve) => r2.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(r2.address() as any).port}`;
});
after(() => r2.close());
beforeEach(() => {
  objects.clear();
  requests.length = 0;
  intercept = null;
});
const store = (): ObjectStore => createObjectStore({ endpoint, ...CREDENTIALS });

const realError = console.error;
const realLog = console.log;
let log: string[] = [];
beforeEach(() => {
  log = [];
  console.error = (...parts: unknown[]) => void log.push(parts.join(" "));
  console.log = (...parts: unknown[]) => void log.push(parts.join(" "));
});
afterEach(() => {
  console.error = realError;
  console.log = realLog;
});

/** A site with a database and two uploaded files, one of them large enough to need many chunks. */
function site() {
  const dir = tempDir();
  const databasePath = path.join(dir, "automarket.db");
  const uploadsDir = path.join(dir, "uploads");
  fs.mkdirSync(path.join(uploadsDir, "cars"), { recursive: true });
  fs.mkdirSync(path.join(uploadsDir, "reels"), { recursive: true });
  fs.writeFileSync(path.join(uploadsDir, "cars", "car-1.jpg"), crypto.randomBytes(1000));
  fs.writeFileSync(path.join(uploadsDir, "reels", "reel-1.mp4"), crypto.randomBytes(700_001));
  const db = new Database(databasePath);
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT); INSERT INTO users (email) VALUES ('private-person@example.com'), ('b@example.com')");
  const paths = { databasePath, uploadsDir, backupRoot: automaticBackupRoot(databasePath) };
  return { dir, db, paths, workDir: path.join(dir, "backups", ".r2-check") };
}
const backupAt = async (s: ReturnType<typeof site>, date: string) => {
  const { name } = await createBackup(s.db, s.paths, new Date(date));
  return { folder: path.join(s.paths.backupRoot, name), stamp: name };
};
const upload = async (s: ReturnType<typeof site>, date: string, kind: "daily" | "weekly" = "daily", to = store()) => {
  const { folder, stamp } = await backupAt(s, date);
  return uploadBackup(folder, stamp, kind, { store: to, encryptionKey: KEY, workDir: s.workDir });
};
/** A verified backup that is only a placeholder, for the cleanup rules. */
const placeholder = (kind: "daily" | "weekly", stamp: string, { proof = true, age = 10 * DAY } = {}) => {
  const modified = new Date(Date.now() - age);
  objects.set(keyOf(kind, stamp), { data: Buffer.from("x"), modified });
  if (proof) objects.set(`${keyOf(kind, stamp)}.verified.json`, { data: Buffer.from("{}"), modified });
};
const stampsOf = async (kind: "daily" | "weekly") => (await verifiedBackups(store(), kind)).map((b) => b.stamp.slice(0, 8));

// ---------------------------------------------------------------------------
describe("request signatures", () => {
  const example = {
    region: "us-east-1",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  };
  const headers = { host: "examplebucket.s3.amazonaws.com", "x-amz-content-sha256": example.payloadHash, "x-amz-date": "20130524T000000Z" };

  test("match AWS's published examples", () => {
    const get = signRequest({ ...example, method: "GET", path: "/test.txt", query: {}, headers: { ...headers, range: "bytes=0-9" } });
    assert.match(get, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
    const list = signRequest({ ...example, method: "GET", path: "/", query: { "max-keys": "2", prefix: "J" }, headers });
    assert.match(list, /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/);
  });

  test("wrong credentials are refused, and the error never contains them", async () => {
    const wrong = createObjectStore({ endpoint, ...CREDENTIALS, secretAccessKey: "wrong-secret" });
    await assert.rejects(wrong.list("daily/"), (e: Error) => {
      assert.equal(e.message, "listing the backups failed: HTTP 403 SignatureDoesNotMatch");
      return true;
    });
  });
});

describe("the encrypted archive", () => {
  const collect = async (s: AsyncIterable<Buffer>) => {
    const parts: Buffer[] = [];
    for await (const c of s) parts.push(c);
    return Buffer.concat(parts);
  };
  const inChunks = async function* (data: Buffer, size: number) {
    for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
  };

  test("has the announced size, hides its contents, and restores exactly, however it arrives", async () => {
    const s = site();
    const { folder } = await backupAt(s, "2026-12-01T01:00:00Z");
    s.db.close();
    const entries = listEntries(folder);
    assert.deepEqual(entries.map((e) => e.name), ["manifest.json", "automarket.db", "uploads/cars/car-1.jpg", "uploads/reels/reel-1.mp4"]);
    const archive = await collect(encryptedArchive(entries, KEY));
    assert.equal(archive.length, archiveSize(entries));
    for (const text of ["private-person@example.com", "SQLite format 3", "manifest.json", "car-1.jpg"]) assert.ok(!archive.includes(text), text);
    assert.ok(!(await collect(encryptedArchive(entries, KEY))).equals(archive), "each archive has its own nonce");

    for (const size of [1, 7, 511, 65_536, archive.length]) {
      if (size === 1 && archive.length > 2_000_000) continue;
      const out = tempDir();
      const { files } = await extractArchive(inChunks(archive, size), KEY, out);
      assert.equal(files, 4);
      for (const e of entries) assert.ok(fs.readFileSync(path.join(out, e.name)).equals(fs.readFileSync(e.file)), `${e.name} in chunks of ${size}`);
    }
  });

  test("a wrong key, any changed byte, or a cut-off file is refused", async () => {
    const s = site();
    const { folder } = await backupAt(s, "2026-12-01T01:00:00Z");
    s.db.close();
    const archive = await collect(encryptedArchive(listEntries(folder), KEY));
    const extract = (data: Buffer, key = KEY) => extractArchive(inChunks(data, 5000), key, tempDir());
    await assert.rejects(extract(archive, crypto.randomBytes(32)));
    for (const at of [0, 9, 300, 5000, archive.length - 20_000, archive.length - 1]) {
      const changed = Buffer.from(archive);
      changed[at] ^= 1;
      await assert.rejects(extract(changed), undefined, `byte ${at}`);
    }
    for (const length of [0, 10, 25, 40, archive.length - 1, archive.length - 600]) {
      await assert.rejects(extract(archive.subarray(0, length)), undefined, `only ${length} bytes`);
    }
    await assert.rejects(extract(Buffer.concat([archive, Buffer.from("x")])), undefined, "extra data");
  });

  test("names can never leave the folder, and only a real key is accepted", () => {
    for (const good of ["automarket.db", "uploads/cars/car-1-ab.jpg"]) assert.ok(isSafeName(good), good);
    for (const bad of ["../x", "a/../../x", "/etc/passwd", "C:\\x", "C:/x", "a//b", "a b", ""]) assert.ok(!isSafeName(bad), bad);
    assert.ok(parseBackupKey(KEY.toString("base64"))?.equals(KEY));
    for (const bad of ["", "password", KEY.toString("hex"), Buffer.alloc(32).toString("base64"), crypto.randomBytes(16).toString("base64")]) {
      assert.equal(parseBackupKey(bad), null);
    }
  });
});

describe("uploading", () => {
  test("a backup counts only after it was downloaded, decrypted and checked", async () => {
    const s = site();
    const stored = await upload(s, "2026-12-01T01:00:00Z");
    assert.deepEqual(requests.filter((r) => !r.includes("list")), [
      "PUT daily/20261201T010000Z.asuaq",
      "GET daily/20261201T010000Z.asuaq",
      "PUT daily/20261201T010000Z.asuaq.verified.json",
    ]);
    const proof = JSON.parse(objects.get(`${stored.key}.verified.json`)!.data.toString());
    assert.equal(proof.sha256, crypto.createHash("sha256").update(objects.get(stored.key)!.data).digest("hex"));
    assert.equal(proof.uploads, 2);
    for (const { data } of objects.values()) assert.ok(!data.includes("private-person@example.com"));
    assert.ok(!fs.existsSync(s.workDir), "the decrypted check copy is gone");
    s.db.close();
  });

  for (const [name, fault] of [
    ["a refused upload", (m: string, k: string, res: http.ServerResponse) => m === "PUT" && k.endsWith(".asuaq") && !!res.writeHead(500).end("<Error><Code>InternalError</Code></Error>")],
    ["a damaged stored file", (m: string, k: string, res: http.ServerResponse) => {
      if (m !== "GET" || !k) return false;
      const data = Buffer.from(objects.get(k)!.data);
      data[data.length >> 1] ^= 1;
      return !!res.writeHead(200).end(data);
    }],
    ["a cut-off download", (m: string, k: string, res: http.ServerResponse) => m === "GET" && !!k && !!res.writeHead(200).end(objects.get(k)!.data.subarray(0, 5000))],
    ["a proof whose answer is lost", (m: string, k: string, res: http.ServerResponse) => {
      if (m !== "PUT" || !k.endsWith(".json")) return false;
      objects.set(k, { data: Buffer.from("{}"), modified: new Date() });
      return !!res.destroy();
    }],
  ] as [string, (m: string, k: string, res: http.ServerResponse) => boolean][]) {
    test(`${name} fails, keeps every older backup, and can be tried again`, async () => {
      const s = site();
      placeholder("daily", "20261120T010000Z");
      placeholder("weekly", "20261120T010000Z");
      const older = [...objects.keys()].sort();
      const { folder, stamp } = await backupAt(s, "2026-12-01T01:00:00Z");
      const options = { store: store(), encryptionKey: KEY, workDir: s.workDir };
      intercept = fault;
      await assert.rejects(uploadBackup(folder, stamp, "daily", options));
      intercept = null;
      assert.deepEqual([...objects.keys()].sort(), older);
      assert.ok(!fs.existsSync(s.workDir));
      await uploadBackup(folder, stamp, "daily", options);
      assert.deepEqual(await stampsOf("daily"), ["20261201", "20261120"]);
      s.db.close();
    });
  }
});

describe("keeping and removing", () => {
  const days = (count: number, from = "2026-11-30T01:00:00Z") =>
    Array.from({ length: count }, (_, i) => new Date(Date.parse(from) - i * DAY).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z"));

  test("the 8th daily backup removes only the oldest daily one", async () => {
    const s = site();
    for (const stamp of days(7)) placeholder("daily", stamp);
    for (const stamp of days(4)) placeholder("weekly", stamp);
    const before = await stampsOf("weekly");
    const stored = await upload(s, "2026-12-01T01:00:00Z");
    assert.equal((await stampsOf("daily")).length, 8, "nothing is removed before the new one is verified");
    assert.deepEqual(await pruneStored(store(), "daily", stored), ["daily/20261124T010000Z.asuaq"]);
    assert.deepEqual(await stampsOf("daily"), ["20261201", "20261130", "20261129", "20261128", "20261127", "20261126", "20261125"]);
    assert.deepEqual(await stampsOf("weekly"), before);
    assert.ok(!objects.has("daily/20261124T010000Z.asuaq.verified.json"));
    s.db.close();
  });

  test("the 5th weekly backup removes only the oldest weekly one", async () => {
    const s = site();
    for (const stamp of days(7)) placeholder("daily", stamp);
    for (const stamp of ["20261129T010000Z", "20261122T010000Z", "20261115T010000Z", "20261108T010000Z"]) placeholder("weekly", stamp);
    const stored = await upload(s, "2026-12-06T01:00:00Z", "weekly");
    assert.deepEqual(await pruneStored(store(), "weekly", stored), ["weekly/20261108T010000Z.asuaq"]);
    assert.deepEqual(await stampsOf("weekly"), ["20261206", "20261129", "20261122", "20261115"]);
    assert.equal((await stampsOf("daily")).length, 7);
    s.db.close();
  });

  test("unverified uploads never count, and nothing is removed unless the new backup is listed", async () => {
    for (const stamp of days(9)) placeholder("daily", stamp);
    placeholder("daily", "20261201T010000Z", { proof: false, age: 0 });
    await assert.rejects(pruneStored(store(), "daily", { key: "daily/20261201T010000Z.asuaq", stamp: "20261201T010000Z", size: 1 }), /nothing was removed/);
    assert.equal((await stampsOf("daily")).length, 9);
  });

  test("leftovers of interrupted runs are removed after a day; other files never are", async () => {
    const s = site();
    placeholder("daily", "20261110T010000Z", { proof: false });
    placeholder("daily", "20261111T010000Z", { proof: false, age: 1000 });
    objects.set("daily/20261112T010000Z.asuaq.verified.json", { data: Buffer.from("{}"), modified: new Date(Date.now() - 10 * DAY) });
    objects.set("daily/owner-notes.txt", { data: Buffer.from("keep"), modified: new Date(0) });
    placeholder("weekly", "20261110T010000Z", { proof: false });
    await pruneStored(store(), "daily", await upload(s, "2026-12-01T01:00:00Z"));
    assert.deepEqual([...objects.keys()].sort(), [
      "daily/20261111T010000Z.asuaq",
      "daily/20261201T010000Z.asuaq",
      "daily/20261201T010000Z.asuaq.verified.json",
      "daily/owner-notes.txt",
      "weekly/20261110T010000Z.asuaq",
    ]);
    s.db.close();
  });
});

describe("the schedule (Egypt time)", () => {
  const at = (text: string) => new Date(text);
  test("a daily backup is due from 03:00, in winter (UTC+2) and in summer time (UTC+3)", () => {
    const fresh = at("2026-12-01T01:05:00Z"); // Tuesday 03:05 in winter
    const week = at("2026-11-29T01:05:00Z"); // Sunday 03:05
    assert.deepEqual(dueKinds({ daily: fresh, weekly: week }, at("2026-12-02T00:59:00Z")), []);
    assert.deepEqual(dueKinds({ daily: fresh, weekly: week }, at("2026-12-02T01:00:00Z")), ["daily"]);
    const summer = at("2026-07-07T00:05:00Z"); // Tuesday 03:05 in summer
    const summerWeek = at("2026-07-05T00:05:00Z");
    assert.deepEqual(dueKinds({ daily: summer, weekly: summerWeek }, at("2026-07-07T23:59:00Z")), []);
    assert.deepEqual(dueKinds({ daily: summer, weekly: summerWeek }, at("2026-07-08T00:00:00Z")), ["daily"]);
  });

  test("the weekly backup comes from Sunday's run, and a missed one is made up for", () => {
    const monday = at("2026-11-30T01:05:00Z");
    const lastSunday = at("2026-11-29T01:05:00Z");
    assert.deepEqual(dueKinds({ daily: monday, weekly: lastSunday }, at("2026-12-05T20:00:00Z")), ["daily"], "Saturday");
    assert.deepEqual(dueKinds({ daily: at("2026-12-05T01:05:00Z"), weekly: lastSunday }, at("2026-12-06T01:00:00Z")), ["daily", "weekly"], "Sunday 03:00");
    assert.deepEqual(dueKinds({ daily: at("2026-12-07T01:05:00Z"), weekly: lastSunday }, at("2026-12-07T09:00:00Z")), ["weekly"], "Sunday was missed");
    assert.deepEqual(dueKinds({ daily: null, weekly: null }, at("2026-12-03T12:00:00Z")), ["daily", "weekly"], "the first run");
  });

  const schedule = (s: ReturnType<typeof site>, startedAt?: number) => {
    const failures: string[] = [];
    const local = createBackupSchedule(s.db, s.paths, (r) => void failures.push(r));
    const run = createR2Schedule({
      store: store(), encryptionKey: KEY, workDir: s.workDir, startedAt,
      makeBackup: (now) => local.current((createdAt) => backupDay(createdAt) === backupDay(now), now),
      onFailure: (r) => void failures.push(r),
    });
    return { run, failures };
  };

  test("40 days of runs keep exactly 7 daily and 4 weekly backups, each of which restores", async () => {
    const s = site();
    const { run, failures } = schedule(s);
    for (let i = 0; i < 40; i++) {
      const now = new Date(Date.parse("2026-11-01T01:10:00Z") + i * DAY); // a Sunday
      assert.equal(await run.runIfDue(now), "created");
      assert.equal(await run.runIfDue(new Date(now.getTime() + 3_600_000)), "not-due");
    }
    assert.deepEqual(failures, []);
    assert.deepEqual(await stampsOf("daily"), ["20261210", "20261209", "20261208", "20261207", "20261206", "20261205", "20261204"]);
    assert.deepEqual(await stampsOf("weekly"), ["20261206", "20261129", "20261122", "20261115"]);
    assert.equal(objects.size, 2 * (7 + 4));
    for (const { key } of await listAll(store())) {
      const folder = path.join(tempDir(), "restored");
      const { manifest } = await restoreTo(store(), key, KEY, folder);
      assert.equal(manifest.uploads.files, 2);
    }
    s.db.close();
  });

  test("a failure raises an alert, keeps everything, and retries reuse the same local backup", async () => {
    const s = site();
    placeholder("daily", "20261120T010000Z");
    const { run, failures } = schedule(s);
    intercept = (m, k, res) => m === "PUT" && k.endsWith(".asuaq") && !!res.writeHead(503).end();
    for (let hour = 0; hour < 5; hour++) assert.equal(await run.runIfDue(new Date(Date.parse("2026-12-01T01:10:00Z") + hour * 3_600_000)), "failed");
    assert.deepEqual(failures, Array(5).fill("uploading failed: HTTP 503"));
    assert.equal(listBackups(s.paths.backupRoot).length, 1, "five tries, one local backup");
    assert.deepEqual(await stampsOf("daily"), ["20261120"]);
    intercept = null;
    assert.equal(await run.runIfDue(new Date("2026-12-01T07:10:00Z")), "created");
    assert.deepEqual(await stampsOf("daily"), ["20261201", "20261120"]);
    assert.ok(log.every((line) => !line.includes(CREDENTIALS.secretAccessKey) && !line.includes(KEY.toString("base64"))));
    s.db.close();
  });

  test("a restart asks R2 what is there, two runs never overlap, and lateness shows", async () => {
    const s = site();
    const now = new Date("2026-12-01T01:10:00Z");
    const first = schedule(s, now.getTime()).run;
    assert.equal(first.state(now.getTime()), "pending");
    const [a, b] = await Promise.all([first.runIfDue(now), first.runIfDue(now)]);
    assert.deepEqual([a, b].sort(), ["created", "running"]);
    assert.equal(first.state(now.getTime() + DAY), "ok");
    assert.equal(first.state(now.getTime() + R2_LATE_MS + 60_000), "late");

    const restarted = schedule(s, now.getTime()).run;
    const before = objects.size;
    assert.equal(await restarted.runIfDue(new Date(now.getTime() + 3_600_000)), "not-due");
    assert.equal(objects.size, before);
    assert.equal(restarted.state(now.getTime() + 3_600_000), "ok");
    s.db.close();
  });
});

describe("restoring and the running server", () => {
  test("a restore never goes over an existing folder, and leaves nothing behind when it fails", async () => {
    const s = site();
    const { key } = await upload(s, "2026-12-01T01:00:00Z");
    const existing = tempDir();
    await assert.rejects(restoreTo(store(), key, KEY, existing), /already exists/);
    const folder = path.join(tempDir(), "new");
    await assert.rejects(restoreTo(store(), key, crypto.randomBytes(32), folder));
    assert.ok(!fs.existsSync(folder));
    await assert.rejects(restoreTo(store(), "daily/20990101T000000Z.asuaq", KEY, folder), /no verified backup/);
    assert.equal((await restoreTo(store(), "latest", KEY, folder)).key, key);
    s.db.close();
  });

  test("the real server backs itself up to R2; that backup restores and starts", async () => {
    const server = await startTestServer({
      env: {
        AUTO_BACKUPS: "true", R2_TEST_ENDPOINT: endpoint, R2_ACCOUNT_ID: "a".repeat(32), R2_BUCKET: CREDENTIALS.bucket,
        R2_ACCESS_KEY_ID: CREDENTIALS.accessKeyId, R2_SECRET_ACCESS_KEY: CREDENTIALS.secretAccessKey, BACKUP_ENCRYPTION_KEY: KEY.toString("base64"),
      },
    });
    dirs.push(server.dir);
    let health: any;
    for (let i = 0; i < 100; i++) {
      health = await (await fetch(`${server.baseUrl}/api/health`)).json();
      if (health.checks.offsite === "ok") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.deepEqual([health.status, health.checks.offsite], ["ok", "ok"]);
    await server.stop();
    assert.equal((await verifiedBackups(store(), "daily")).length, 1);
    assert.equal((await verifiedBackups(store(), "weekly")).length, 1, "a separate object");

    const folder = path.join(tempDir(), "restored");
    await restoreTo(store(), "latest", KEY, folder);
    const results = await restoreTest(folder);
    assert.deepEqual(results.filter((r: any) => !r.ok), []);
    assert.ok(results.length >= 5);
  });

  test("missing or wrong settings turn R2 off with a warning, and never stop the server", async () => {
    const base = { NODE_ENV: "production", JWT_SECRET: "k".repeat(16) + "9f3b7a1c5d2e8f4a6b0c", BREVO_API_KEY: "xkeysib-test-value", BREVO_SENDER_EMAIL: "no-reply@example.com" };
    const good = { R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef", R2_BUCKET: "asuaq-backups", R2_ACCESS_KEY_ID: "id", R2_SECRET_ACCESS_KEY: "secret-value", BACKUP_ENCRYPTION_KEY: KEY.toString("base64") };
    const load = (extra: Record<string, string>) => loadConfig({ ...base, ...extra } as NodeJS.ProcessEnv, "/app");
    assert.deepEqual([load({}).r2, load({}).r2Misconfigured, load({}).warnings], [undefined, false, []]);
    const full = load({ ...good, R2_TEST_ENDPOINT: "http://127.0.0.1:1" });
    assert.equal(full.r2?.endpoint, `https://${good.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, "production ignores the test address");
    assert.ok(full.r2?.encryptionKey.equals(KEY));
    for (const bad of [{ R2_BUCKET: "" }, { R2_ACCOUNT_ID: "https://evil.example" }, { BACKUP_ENCRYPTION_KEY: "password" }, { R2_SECRET_ACCESS_KEY: "" }]) {
      const config = load({ ...good, ...bad });
      assert.equal(config.r2, undefined);
      assert.equal(config.r2Misconfigured, true);
      assert.ok(config.warnings[0].includes(Object.keys(bad)[0]));
      assert.ok(!config.warnings[0].includes("secret-value"));
    }
  });
});
