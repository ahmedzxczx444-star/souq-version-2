// Automatic backups (services/backup.ts). Throwaway folders only.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";
import Database from "better-sqlite3";
import {
  automaticBackupRoot,
  createBackup,
  createBackupSchedule,
  DAILY_KEPT,
  expiredBackups,
  listBackups,
  pruneBackups,
} from "../services/backup";
import { api, makeTempDir, startTestServer } from "./helpers";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = new Date("2026-12-01T01:00:00.000Z");
const dirs: string[] = [];

after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function site() {
  const dir = makeTempDir();
  dirs.push(dir);
  const databasePath = path.join(dir, "automarket.db");
  const uploadsDir = path.join(dir, "uploads");
  fs.mkdirSync(path.join(uploadsDir, "cars"), { recursive: true });
  fs.writeFileSync(path.join(uploadsDir, "cars", "a.jpg"), "photo-a");
  fs.writeFileSync(path.join(uploadsDir, "cars", "b.jpg"), "photo-bb");
  const db = new Database(databasePath);
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT); CREATE TABLE cars (id INTEGER PRIMARY KEY, make TEXT)");
  for (let i = 0; i < 50; i++) db.prepare("INSERT INTO users (email) VALUES (?)").run(`u${i}@test.invalid`);
  return { dir, db, paths: { databasePath, uploadsDir, backupRoot: automaticBackupRoot(databasePath) } };
}

const hash = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const silently = async <T>(run: () => Promise<T>): Promise<T> => {
  const { error } = console;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = error;
  }
};

describe("making a backup", () => {
  test("it restores to the same data and files, and the live ones are untouched", async () => {
    const { db, paths } = site();
    const liveBefore = hash(paths.databasePath);
    const { name, manifest } = await createBackup(db, paths, START);
    assert.equal(name, "20261201T010000Z");

    const folder = path.join(paths.backupRoot, name);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8")), manifest);
    assert.equal(manifest.database.integrity_check, "ok");
    assert.deepEqual(manifest.database.row_counts, { cars: 0, users: 50 });
    assert.equal(manifest.database.sha256, hash(path.join(folder, "automarket.db")));
    assert.equal(manifest.database.bytes, fs.statSync(path.join(folder, "automarket.db")).size);
    assert.deepEqual(manifest.uploads, { files: 2, bytes: 15 });

    const restored = new Database(path.join(folder, "automarket.db"), { readonly: true });
    assert.equal((restored.prepare("SELECT COUNT(*) n FROM users").get() as any).n, 50);
    restored.close();
    assert.equal(fs.readFileSync(path.join(folder, "uploads", "cars", "b.jpg"), "utf8"), "photo-bb");

    assert.equal(hash(paths.databasePath), liveBefore);
    db.close();
  });

  test("a file deleted from the site stays in the backup, and the copies take no extra space", async () => {
    const { db, paths } = site();
    const { name } = await createBackup(db, paths, START);
    const live = path.join(paths.uploadsDir, "cars", "a.jpg");
    const saved = path.join(paths.backupRoot, name, "uploads", "cars", "a.jpg");
    assert.equal(fs.statSync(live).ino, fs.statSync(saved).ino, "the same file on disk, not a second copy");
    fs.rmSync(live);
    assert.equal(fs.readFileSync(saved, "utf8"), "photo-a");
    db.close();
  });

  test("changes written during the copy, including in WAL mode, give one consistent state", async () => {
    const { db, paths } = site();
    db.pragma("journal_mode = WAL");
    // Each transaction adds one user and one car, so a consistent copy has exactly 50 more users than cars.
    const write = db.transaction((i: number) => {
      db.prepare("INSERT INTO users (email) VALUES (?)").run(`w${i}-${"x".repeat(2000)}`);
      db.prepare("INSERT INTO cars (make) VALUES (?)").run("y".repeat(2000));
    });
    for (let i = 0; i < 1500; i++) write(i);
    let more = 0;
    const timer = setInterval(() => write(10_000 + more++), 1);
    const { manifest } = await createBackup(db, paths, START);
    clearInterval(timer);
    const { users, cars } = manifest.database.row_counts;
    assert.equal(manifest.database.integrity_check, "ok");
    assert.ok(cars >= 1500, "committed WAL data is included");
    assert.equal(users - cars, 50);
    db.close();
  });

  test("a failed run leaves no finished backup, and leftovers of an interrupted run are cleared", async () => {
    const { db, paths } = site();
    fs.mkdirSync(path.join(paths.backupRoot, ".partial-20261130T010000Z"), { recursive: true });
    fs.writeFileSync(path.join(paths.backupRoot, ".partial-20261130T010000Z", "automarket.db"), "half");
    db.exec("DROP TABLE users");
    await assert.rejects(createBackup(db, paths, START), /no users table/);
    assert.deepEqual(fs.readdirSync(paths.backupRoot), []);
    assert.deepEqual(listBackups(paths.backupRoot), []);
    db.close();
  });

  test("a folder without a manifest is not counted as a backup", () => {
    const { db, paths } = site();
    fs.mkdirSync(path.join(paths.backupRoot, "20261201T010000Z"), { recursive: true });
    assert.deepEqual(listBackups(paths.backupRoot), []);
    db.close();
  });
});

describe("keeping and removing backups", () => {
  const daily = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const createdAt = new Date(START.getTime() - i * DAY);
      return { name: createdAt.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z"), createdAt };
    });

  test("the newest 7 are kept, plus the newest of each of the previous 4 weeks", () => {
    const backups = daily(60);
    const expired = new Set(expiredBackups(backups));
    const kept = backups.filter((b) => !expired.has(b.name)).map((b) => b.name.slice(0, 8));
    // 1 December 2026 is a Tuesday. The previous weeks end on Sundays: 29, 22, 15 and 8 November.
    assert.deepEqual(kept, ["20261201", "20261130", "20261129", "20261128", "20261127", "20261126", "20261125", "20261122", "20261115", "20261108"]);
  });

  test("nothing expires while there are 7 or fewer, however old they are", () => {
    assert.deepEqual(expiredBackups(daily(DAILY_KEPT).map((b) => ({ ...b, createdAt: new Date(b.createdAt.getTime() - 400 * DAY) }))), []);
  });

  test("only expired automatic backups are deleted: manual backups and other files stay", async () => {
    const { db, paths } = site();
    const manual = path.join(path.dirname(paths.backupRoot), "automarket-20261017T225242Z.db");
    for (const { name } of daily(12)) {
      fs.mkdirSync(path.join(paths.backupRoot, name), { recursive: true });
      fs.writeFileSync(path.join(paths.backupRoot, name, "manifest.json"), "{}");
    }
    fs.writeFileSync(manual, "manual backup");
    fs.writeFileSync(path.join(paths.backupRoot, "notes.txt"), "keep me");
    fs.mkdirSync(path.join(paths.backupRoot, "20200101T000000Z"));
    const removed = pruneBackups(paths.backupRoot);
    // 24 and 23 November fall in a week whose newest backup is already kept; 22 November is kept for its own week.
    assert.deepEqual(removed.map((n) => n.slice(0, 8)), ["20261124", "20261123", "20261121", "20261120"]);
    assert.equal(fs.readFileSync(manual, "utf8"), "manual backup");
    assert.ok(fs.existsSync(path.join(paths.backupRoot, "notes.txt")));
    assert.ok(fs.existsSync(path.join(paths.backupRoot, "20200101T000000Z")), "not a finished backup, so not ours to delete");
    assert.ok(fs.existsSync(path.join(paths.uploadsDir, "cars", "a.jpg")));
    db.close();
  });
});

describe("the schedule", () => {
  test("one backup a day, counted from the newest on disk even after a restart", async () => {
    const { db, paths } = site();
    const failures: string[] = [];
    const first = createBackupSchedule(db, paths, (r) => failures.push(r));
    assert.equal(first.lastBackupAt(), null);
    assert.equal(await first.runIfDue(START), "created");
    assert.equal(await first.runIfDue(new Date(START.getTime() + 23 * HOUR)), "not-due");
    const afterRestart = createBackupSchedule(db, paths, (r) => failures.push(r));
    assert.equal(await afterRestart.runIfDue(new Date(START.getTime() + 2 * HOUR)), "not-due");
    assert.equal(await afterRestart.runIfDue(new Date(START.getTime() + DAY)), "created");
    assert.equal(afterRestart.lastBackupAt()?.toISOString(), "2026-12-02T01:00:00.000Z");
    assert.deepEqual(failures, []);
    db.close();
  });

  test("two runs never overlap", async () => {
    const { db, paths } = site();
    const schedule = createBackupSchedule(db, paths, () => {});
    const both = await Promise.all([schedule.runIfDue(START), schedule.runIfDue(START)]);
    assert.deepEqual(both.sort(), ["created", "running"]);
    assert.equal(listBackups(paths.backupRoot).length, 1);
    db.close();
  });

  test("a failure is reported, keeps the earlier backups, and is retried", async () => {
    const { db, paths } = site();
    const failures: string[] = [];
    const schedule = createBackupSchedule(db, paths, (r) => failures.push(r));
    await schedule.runIfDue(START);
    db.exec("ALTER TABLE users RENAME TO users_old");
    const next = new Date(START.getTime() + DAY);
    assert.equal(await silently(() => schedule.runIfDue(next)), "failed");
    assert.match(failures[0], /no users table/);
    assert.equal(listBackups(paths.backupRoot).length, 1);
    db.exec("ALTER TABLE users_old RENAME TO users");
    assert.equal(await schedule.runIfDue(new Date(next.getTime() + HOUR)), "created");
    assert.equal(listBackups(paths.backupRoot).length, 2);
    db.close();
  });
});

test("the running server makes its own first backup and reports it in /api/health", async () => {
  const server = await startTestServer({ env: { AUTO_BACKUPS: "true", UPLOAD_MIN_FREE_MB: "1" } });
  try {
    const root = automaticBackupRoot(server.dbPath);
    for (let i = 0; i < 50 && listBackups(root).length === 0; i++) await new Promise((r) => setTimeout(r, 100));
    const [backup] = listBackups(root);
    assert.ok(backup, server.output());
    const copy = new Database(path.join(root, backup.name, "automarket.db"), { readonly: true });
    assert.equal((copy.prepare("SELECT COUNT(*) n FROM cars").get() as any).n, 10);
    copy.close();

    const health = await api(server, "GET", "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.status, "ok");
    assert.deepEqual(health.json.checks, { database: "ok", storage: "ok", backup: "ok", offsite: "off", email: "ok" });
    // Backups are never reachable from the internet.
    for (const url of [`/uploads/../backups/auto/${backup.name}/automarket.db`, `/backups/auto/${backup.name}/manifest.json`]) {
      const res = await fetch(server.baseUrl + url.replace("..", "%2e%2e"));
      assert.equal(res.status, 404, url);
    }
  } finally {
    await server.stop();
  }
});

test("outside production, backups are off unless asked for", async () => {
  const server = await startTestServer({ env: { UPLOAD_MIN_FREE_MB: "1" } });
  try {
    await new Promise((r) => setTimeout(r, 1200));
    assert.deepEqual(listBackups(automaticBackupRoot(server.dbPath)), []);
    assert.equal((await api(server, "GET", "/api/health")).json.checks.backup, "off");
  } finally {
    await server.stop();
  }
});
