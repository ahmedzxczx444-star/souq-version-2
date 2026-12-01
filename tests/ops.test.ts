// The operations scripts in ops/. Local servers and throwaway folders only:
// "the server" in the off-site tests is this computer, through the same script
// that runs on Railway.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import Database from "better-sqlite3";
import { automaticBackupRoot, createBackup } from "../services/backup";
import { createCar, createDealer, makeTempDir, placedImage, PNG_BYTES, startTestServer, TestServer, withDb } from "./helpers";

const { pullBackup, verifyBackup, expiredCopies, isSafePath, railwayRunner } = (await import("../ops/offsite/pull-backup.mjs" as string)) as any;
const { restoreTest } = (await import("../ops/offsite/restore-test.mjs" as string)) as any;
const { checkOnce, checkSite } = (await import("../ops/monitoring/check-site.mjs" as string)) as any;

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("off-site copy and restore", () => {
  let server: TestServer;
  let db: Database.Database;
  let root: string;
  let destination: string;
  let calls = 0;
  const DAY1 = new Date("2026-12-01T01:00:00.000Z");
  const DAY2 = new Date("2026-12-02T01:00:00.000Z");
  /** Runs the same script the way `railway ssh "node -"` does. */
  const onServer = (script: string) => {
    calls++;
    return spawnSync(process.execPath, ["-"], { input: script, encoding: "utf8", maxBuffer: 1e9 }).stdout;
  };
  const backup = (now: Date) => createBackup(db, { databasePath: server.dbPath, uploadsDir: path.join(server.dir, "uploads"), backupRoot: root }, now);
  const pull = (now: Date, run: (s: string) => string = onServer) => pullBackup({ destination }, run, { now, root });

  before(async () => {
    server = await startTestServer();
    const dealer = createDealer(server, "active");
    const photo = placedImage(server);
    const carId = createCar(server, dealer.dealerId);
    withDb(server, (d) => d.prepare("UPDATE cars SET images = ? WHERE id = ?").run(JSON.stringify([photo]), carId));
    await server.stop();
    db = new Database(server.dbPath);
    root = automaticBackupRoot(server.dbPath);
    destination = path.join(makeTempDir(), "copies");
    dirs.push(server.dir, path.dirname(destination));
  });
  after(() => db.close());

  test("without any backup on the server, it fails instead of reporting success", () => {
    assert.throws(() => pull(DAY1), /no automatic backup yet/);
  });

  test("the newest backup is copied, verified, and can be restored and started", async () => {
    const { name } = await backup(DAY1);
    const result = pull(DAY1);
    assert.equal(result.name, name);
    assert.equal(result.downloaded, 3, "database, manifest and one photo");
    const folder = path.join(destination, name);
    assert.equal(verifyBackup(folder).uploads.files, 1);
    assert.deepEqual(fs.readdirSync(destination), [name], "no partial folder is left");

    const results = await restoreTest(folder);
    assert.deepEqual(results.filter((r: any) => !r.ok), []);
    assert.equal(results.length, 6, results.map((r: any) => r.name).join("; "));
  });

  test("running again changes nothing; the next day only downloads what is new", async () => {
    const before = calls;
    assert.deepEqual(pull(DAY1), { name: "20261201T010000Z", downloaded: 0, linked: 0, removed: [] });
    assert.equal(calls - before, 1);

    fs.writeFileSync(path.join(server.dir, "uploads", "cars", "new.png"), PNG_BYTES);
    await backup(DAY2);
    const next = pull(DAY2);
    assert.deepEqual([next.downloaded, next.linked], [3, 1], "new database, manifest and photo; the old photo is already here");
    assert.equal(verifyBackup(path.join(destination, next.name)).uploads.files, 2);
    assert.equal(verifyBackup(path.join(destination, "20261201T010000Z")).uploads.files, 1, "the first copy is unchanged");
  });

  test("a stale backup on the server is an error, even though the copy here is fine", () => {
    assert.throws(() => pull(new Date(DAY2.getTime() + 27 * 3_600_000)), /27 hours old: automatic backups have stopped/);
  });

  test("a damaged or cut-off transfer is refused and leaves nothing behind", async () => {
    const DAY3 = new Date("2026-12-03T01:00:00.000Z");
    await backup(DAY3);
    let n = 0;
    const damaging = (script: string) => {
      const out = onServer(script);
      // Flip one character inside the first file's data.
      return n++ === 0 ? out : out.replace(/(\n[A-Za-z0-9+/]{40})([A-Za-z0-9+/])/, (_m, a, b) => a + (b === "A" ? "B" : "A"));
    };
    assert.throws(() => pull(DAY3, damaging), /damaged on the way/);
    assert.throws(() => pull(DAY3, () => "SOUQ-BEGIN\n{\"name\":"), /did not arrive completely/);
    assert.throws(() => pull(DAY3, () => "Permission denied"), /did not arrive completely/);
    assert.deepEqual(fs.readdirSync(destination).sort(), ["20261201T010000Z", "20261202T010000Z"]);
  });

  test("only one copy runs at a time, and a run that was cut off does not block later ones", () => {
    const lock = path.join(destination, ".copying");
    let blocked = 0;
    const DAY3 = new Date("2026-12-03T01:00:00.000Z");
    const first = pull(DAY3, (script) => {
      assert.throws(() => pull(DAY3), /another copy is already running/);
      assert.ok(fs.existsSync(lock), "the second run did not remove the first one's lock");
      blocked++;
      return onServer(script);
    });
    assert.equal(first.name, "20261203T010000Z");
    assert.ok(blocked > 0);
    assert.ok(!fs.existsSync(lock), "the lock is removed afterwards");

    assert.throws(() => pull(DAY3, () => "Permission denied"), /did not arrive completely/);
    assert.ok(!fs.existsSync(lock), "also after a failed run");

    fs.writeFileSync(lock, "1");
    assert.throws(() => pull(DAY3), /another copy is already running/);
    const fourHoursAgo = new Date(Date.now() - 4 * 3_600_000);
    fs.utimesSync(lock, fourHoursAgo, fourHoursAgo);
    assert.equal(pull(DAY3).name, "20261203T010000Z");
    assert.ok(!fs.existsSync(lock));
    fs.rmSync(path.join(destination, "20261203T010000Z"), { recursive: true }); // the next tests use this name
  });

  test("a copy damaged on this computer is noticed, and cannot pass the restore test", async () => {
    const folder = path.join(destination, "20261202T010000Z");
    const file = path.join(folder, "automarket.db");
    const original = fs.readFileSync(file);
    const damaged = Buffer.from(original);
    damaged[5000] ^= 0xff;
    fs.writeFileSync(file, damaged);
    assert.throws(() => verifyBackup(folder), /checksum does not match/);
    assert.deepEqual((await restoreTest(folder)).map((r: any) => r.ok), [false]);
    fs.writeFileSync(file, original);
    fs.rmSync(path.join(folder, "uploads", "cars", "new.png"));
    assert.throws(() => verifyBackup(folder), /uploads: 1 files/);
  });

  test("file names from the server can never leave the backup folder", () => {
    for (const good of ["automarket.db", "uploads/cars/car-1-ab.jpg"]) assert.ok(isSafePath(good), good);
    for (const bad of ["../x", "uploads/../../x", "/etc/passwd", "C:\\x", "C:/x", "uploads//x", "a b", "", null]) assert.ok(!isSafePath(bad), String(bad));
    const evil = () => 'SOUQ-BEGIN\n{"name":"20261203T010000Z","files":[["../evil.txt",4]]}\nSOUQ-END\n';
    assert.throws(() => pull(new Date("2026-12-03T02:00:00.000Z"), evil), /unexpected file name/);
  });

  test("local copies older than 35 days are removed, but the newest 7 always stay", () => {
    const names = Array.from({ length: 60 }, (_, i) =>
      new Date(DAY1.getTime() - i * 86_400_000).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")
    );
    const kept = (now: Date) => names.filter((n) => !expiredCopies(names, now).includes(n));
    assert.equal(kept(DAY1).length, 36, "today and the 35 days before it");
    assert.equal(kept(DAY1).at(-1), "20261027T010000Z");
    assert.equal(kept(new Date(DAY1.getTime() + 365 * 86_400_000)).length, 7);
  });

  test("a missing or invalid service id is refused before anything runs", () => {
    assert.throws(() => railwayRunner({ project: "x" }), /no valid "project" id/);
  });
});

describe("site monitor", () => {
  let health: { status: number; body: string };
  let homeStatus: number;
  let scriptType: string;
  let base: string;
  const requests: string[] = [];
  const site = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.url === "/api/health") return void res.writeHead(health.status, { "Content-Type": "application/json" }).end(health.body);
    if (req.url === "/api/cars") return void res.writeHead(200, { "Content-Type": "application/json" }).end("[]");
    if (req.url?.startsWith("/assets/")) return void res.writeHead(200, { "Content-Type": scriptType }).end("x");
    res.writeHead(homeStatus, { "Content-Type": "text/html" }).end('<div id="root"></div><script src="/assets/index-Ab_1-2.js"></script>');
  });
  const healthy = () => {
    health = { status: 200, body: JSON.stringify({ status: "ok", uptime: 1, checks: { database: "ok", storage: "ok", backup: "pending", email: "ok" } }) };
    homeStatus = 200;
    scriptType = "application/javascript";
  };

  before(async () => {
    await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(site.address() as any).port}`;
  });
  after(() => site.close());

  test("a healthy site passes, and only public, read-only pages are requested", async () => {
    healthy();
    assert.deepEqual(await checkOnce(base, "full"), []);
    assert.deepEqual(requests, ["GET /api/health", "GET /", "GET /assets/index-Ab_1-2.js", "GET /api/cars"]);
  });

  test("the version before the detailed health report also passes", async () => {
    healthy();
    health.body = '{"status":"ok","uptime":5}';
    assert.deepEqual(await checkOnce(base, "full"), []);
  });

  test("late backups and other warnings fail the daily check, not the uptime check", async () => {
    healthy();
    health.body = JSON.stringify({ status: "degraded", uptime: 1, checks: { database: "ok", storage: "low", backup: "late", email: "ok" } });
    assert.deepEqual(await checkOnce(base, "up"), []);
    assert.deepEqual(await checkOnce(base, "full"), ["health: storage is low, backup is late"]);
  });

  test("a broken database, page or script is an outage", async () => {
    healthy();
    health = { status: 503, body: '{"status":"unavailable"}' };
    homeStatus = 502;
    assert.deepEqual(await checkOnce(base, "up"), ["health: HTTP 503", "home page: HTTP 502"]);
    healthy();
    scriptType = "text/html";
    assert.deepEqual(await checkOnce(base, "up"), ["home page: its JavaScript file does not load"]);
  });

  test("one blip is not an outage, but a site that stays down is", async () => {
    healthy();
    homeStatus = 502;
    setTimeout(healthy, 80);
    assert.deepEqual(await checkSite(base, "up", { attempts: 3, waitMs: 150 }), []);
    const down = await checkSite("http://127.0.0.1:1", "up", { attempts: 2, waitMs: 10, timeoutMs: 2000 });
    assert.equal(down.length, 3);
  });

  test("the command exits with 1 when the check fails, which is what makes GitHub send its email", () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ["ops/monitoring/check-site.mjs", ...args], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_ACTIONS: "true", CHECK_WAIT_MS: "1" },
      });
    const down = run("up", "http://127.0.0.1:1");
    assert.equal(down.status, 1);
    assert.match(down.stdout, /::error title=Site check::health: /);
    assert.equal(run("sideways").status, 2);
  });
});
