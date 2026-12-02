// Automatic daily backups, kept beside the live data on the persistent volume:
//
//   <root>/<YYYYMMDDTHHMMSSZ>/automarket.db   consistent copy (SQLite online backup)
//                             uploads/        every uploaded file
//                             manifest.json   sizes, checksum, row counts
//
// The live database and uploads are only read. A backup is built in a
// ".partial-" folder and gets its final name only after it has been verified,
// so an interrupted or failed run never looks like a finished backup.
//
// Uploaded files never change once stored, so each backup holds hard links to
// them: they take no extra space, and a file deleted from the site stays in
// the backups until those expire.
//
// This protects against mistakes and damage to the data. It does not protect
// against losing the volume: ops/offsite/ copies the backups to another place.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { freeBytes } from "./media";

export const BACKUP_NAME = /^\d{8}T\d{6}Z$/;
export const DAILY_KEPT = 7;
/** Weeks before the newest backup's own week. */
export const WEEKLY_KEPT = 4;

const HOUR_MS = 60 * 60 * 1000;
/** A new backup is made once the newest one is this old. */
const BACKUP_EVERY_MS = 24 * HOUR_MS - 10 * 60 * 1000;
/** Free space that must remain after the copy, so a backup never fills the volume. */
const SPARE_BYTES = 50 * 1024 * 1024;

export interface BackupPaths {
  databasePath: string;
  uploadsDir: string;
  /** Only this folder is ever written to or pruned. */
  backupRoot: string;
}

export interface BackupManifest {
  version: 1;
  created_at: string;
  commit: string | null;
  database: { file: string; bytes: number; sha256: string; integrity_check: string; row_counts: Record<string, number> };
  uploads: { files: number; bytes: number };
}

/** Where automatic backups go: next to the database, apart from any manual backups. */
export function automaticBackupRoot(databasePath: string): string {
  return path.join(path.dirname(databasePath), "backups", "auto");
}

function stampOf(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function dateOf(stamp: string): Date {
  return new Date(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
}

/** Finished backups, newest first. */
export function listBackups(backupRoot: string): { name: string; createdAt: Date }[] {
  if (!fs.existsSync(backupRoot)) return [];
  return fs
    .readdirSync(backupRoot)
    .filter((name) => BACKUP_NAME.test(name) && fs.existsSync(path.join(backupRoot, name, "manifest.json")))
    .sort()
    .reverse()
    .map((name) => ({ name, createdAt: dateOf(name) }));
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")))
      .on("error", reject);
  });
}

function rowCounts(db: Database.Database): Record<string, number> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    counts[name] = (db.prepare(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`).get() as { n: number }).n;
  }
  return counts;
}

/** Hard-links every regular file under `from` into `to`. Symbolic links are not followed. */
function linkTree(from: string, to: string): { files: number; bytes: number } {
  fs.mkdirSync(to, { recursive: true });
  const total = { files: 0, bytes: 0 };
  if (!fs.existsSync(from)) return total;
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      const inner = linkTree(source, target);
      total.files += inner.files;
      total.bytes += inner.bytes;
    } else if (entry.isFile()) {
      try {
        fs.linkSync(source, target);
      } catch (e: any) {
        if (e?.code === "ENOENT") continue; // deleted from the site while the backup ran
        throw e;
      }
      total.files += 1;
      total.bytes += fs.statSync(target).size;
    }
  }
  return total;
}

/**
 * Makes and verifies one backup. `db` is the server's own connection: SQLite
 * includes what it writes during the copy, so the copy is one consistent state.
 * Throws, leaving no finished backup behind, if anything does not check out.
 */
export async function createBackup(db: Database.Database, paths: BackupPaths, now: Date = new Date()): Promise<{ name: string; manifest: BackupManifest }> {
  const { databasePath, uploadsDir, backupRoot } = paths;
  const name = stampOf(now);
  const finished = path.join(backupRoot, name);
  if (fs.existsSync(finished)) throw new Error(`a backup named ${name} already exists`);

  fs.mkdirSync(backupRoot, { recursive: true });
  // Left by a run that was interrupted (for example by a deploy); never a finished backup.
  for (const entry of fs.readdirSync(backupRoot)) {
    if (entry.startsWith(".partial-")) fs.rmSync(path.join(backupRoot, entry), { recursive: true, force: true });
  }

  const needed = fs.statSync(databasePath).size * 2 + SPARE_BYTES;
  if (freeBytes(backupRoot) < needed) throw new Error("not enough free space for a backup");

  const partial = path.join(backupRoot, `.partial-${name}`);
  try {
    fs.mkdirSync(partial);
    const copyPath = path.join(partial, "automarket.db");
    await db.backup(copyPath);

    const copy = new Database(copyPath, { readonly: true, fileMustExist: true });
    let integrity: string;
    let counts: Record<string, number>;
    try {
      integrity = String(copy.pragma("integrity_check", { simple: true }));
      if (integrity !== "ok") throw new Error("the copy failed SQLite's integrity check");
      counts = rowCounts(copy);
    } finally {
      copy.close();
    }
    if (!("users" in counts)) throw new Error("the copy has no users table");

    const uploads = linkTree(uploadsDir, path.join(partial, "uploads"));
    const manifest: BackupManifest = {
      version: 1,
      created_at: now.toISOString(),
      commit: process.env.RAILWAY_GIT_COMMIT_SHA || null,
      database: {
        file: "automarket.db",
        bytes: fs.statSync(copyPath).size,
        sha256: await sha256(copyPath),
        integrity_check: integrity,
        row_counts: counts,
      },
      uploads,
    };
    fs.writeFileSync(path.join(partial, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    fs.renameSync(partial, finished);
    return { name, manifest };
  } catch (e) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw e;
  }
}

/**
 * Which finished backups have expired. Kept: the newest 7, and the newest of
 * each of the previous 4 calendar weeks (UTC, Monday first) that have one.
 */
export function expiredBackups(backups: { name: string; createdAt: Date }[]): string[] {
  const newestFirst = [...backups].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const keep = new Set(newestFirst.slice(0, DAILY_KEPT).map((b) => b.name));
  const weeks = new Set<number>();
  for (const backup of newestFirst) {
    // 1 January 1970 was a Thursday: three days earlier makes weeks start on Monday.
    const week = Math.floor((backup.createdAt.getTime() / (24 * HOUR_MS) + 3) / 7);
    if (weeks.has(week)) continue;
    // One more than the previous weeks: the first week found is the current one.
    if (weeks.size === WEEKLY_KEPT + 1) break;
    weeks.add(week);
    keep.add(backup.name);
  }
  return newestFirst.filter((b) => !keep.has(b.name)).map((b) => b.name);
}

/** Deletes expired automatic backups. Nothing else in the folder, or outside it, is touched. */
export function pruneBackups(backupRoot: string): string[] {
  const expired = expiredBackups(listBackups(backupRoot));
  for (const name of expired) fs.rmSync(path.join(backupRoot, name), { recursive: true, force: true });
  return expired;
}

export interface BackupSchedule {
  /** When the newest finished backup was made, or null if there is none. */
  lastBackupAt: () => Date | null;
  /** Makes a backup if one is due. Never throws. */
  runIfDue: (now?: Date) => Promise<"created" | "not-due" | "running" | "failed">;
  /** The newest finished backup that `isCurrent` accepts, or a new one. Throws if that fails. */
  current: (isCurrent: (createdAt: Date) => boolean, now?: Date) => Promise<{ folder: string; stamp: string }>;
}

/** Decides when backups are due. The newest backup on disk counts, so restarts and deploys do not matter. */
export function createBackupSchedule(
  db: Database.Database,
  paths: BackupPaths,
  onFailure: (reason: string) => void
): BackupSchedule {
  let running = false;
  const lastBackupAt = () => listBackups(paths.backupRoot)[0]?.createdAt ?? null;
  const logCreated = (name: string, manifest: BackupManifest, removed: string[]) =>
    console.log(
      `[backup] ${name}: database ${manifest.database.bytes} bytes, integrity ok, ${manifest.uploads.files} uploaded file(s)` +
        (removed.length ? `; removed ${removed.length} expired backup(s)` : "")
    );
  return {
    lastBackupAt,
    async current(isCurrent, now = new Date()) {
      if (running) throw new Error("another backup is running");
      const newest = listBackups(paths.backupRoot)[0];
      if (newest && isCurrent(newest.createdAt)) return { folder: path.join(paths.backupRoot, newest.name), stamp: newest.name };
      running = true;
      try {
        const { name, manifest } = await createBackup(db, paths, now);
        logCreated(name, manifest, pruneBackups(paths.backupRoot));
        return { folder: path.join(paths.backupRoot, name), stamp: name };
      } finally {
        running = false;
      }
    },
    async runIfDue(now = new Date()) {
      if (running) return "running";
      running = true;
      try {
        const last = lastBackupAt();
        if (last && now.getTime() - last.getTime() < BACKUP_EVERY_MS) return "not-due";
        const { name, manifest } = await createBackup(db, paths, now);
        logCreated(name, manifest, pruneBackups(paths.backupRoot));
        return "created";
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        console.error("[backup] failed:", e);
        onFailure(reason);
        return "failed";
      } finally {
        running = false;
      }
    },
  };
}
