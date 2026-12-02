// Encrypted off-site backups in Cloudflare R2, apart from the server and its
// volume:
//
//   daily/<YYYYMMDDTHHMMSSZ>.asuaq    the latest 7 are kept
//   weekly/<YYYYMMDDTHHMMSSZ>.asuaq   the latest 4 are kept
//   <either>.verified.json            written only after the checks below
//
// A backup counts only once it has been downloaded again, decrypted, and its
// database opened and checked (verifyFolder). Only then are older ones of the
// SAME kind removed, so a failed run never costs an existing backup. Daily and
// weekly backups are separate objects, and each cleanup only ever works inside
// its own folder.
//
// Runs are due at 03:00 in Egypt. The backups in R2 decide whether one is
// still missing, so restarts, deploys and daylight saving time do not matter,
// and a missed run is made up for as soon as the server is back.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import type { BackupManifest } from "./backup";
import { archiveSize, encryptedArchive, extractArchive, listEntries } from "./backupArchive";
import { freeBytes } from "./media";
import type { ObjectStore } from "./objectStore";
import { Readable } from "stream";

export type BackupKind = "daily" | "weekly";
export const KEEP: Record<BackupKind, number> = { daily: 7, weekly: 4 };
const ZONE = "Africa/Cairo";
const RUN_HOUR = 3;
/** Sunday. */
const WEEKLY_DAY = 0;
const DAY_MS = 24 * 60 * 60 * 1000;
/** R2 takes at most 5 GiB in one upload. */
const MAX_UPLOAD_BYTES = 5 * 1024 ** 3;
/** Space that must stay free while a backup is checked. */
const SPARE_BYTES = 100 * 1024 * 1024;

const KEY = /^(daily|weekly)\/(\d{8}T\d{6}Z)\.asuaq$/;
export const keyOf = (kind: BackupKind, stamp: string) => `${kind}/${stamp}.asuaq`;
const proofOf = (key: string) => `${key}.verified.json`;
export const dateOf = (stamp: string) =>
  new Date(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));

export interface StoredBackup {
  key: string;
  stamp: string;
  size: number;
}

/** The verified backups of one kind, newest first. Unverified uploads never count. */
export async function verifiedBackups(store: ObjectStore, kind: BackupKind): Promise<StoredBackup[]> {
  const objects = await store.list(`${kind}/`);
  const keys = new Set(objects.map((o) => o.key));
  return objects
    .filter((o) => KEY.exec(o.key)?.[1] === kind && keys.has(proofOf(o.key)))
    .map((o) => ({ key: o.key, stamp: KEY.exec(o.key)![2], size: o.size }))
    .sort((a, b) => (a.stamp < b.stamp ? 1 : -1));
}

/** The calendar date (as a UTC midnight), hour and weekday in Egypt. */
function cairo(now: Date): { day: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return { day: Date.UTC(get("year"), get("month") - 1, get("day")), hour: get("hour") };
}

/** Days are counted from 03:00 to 03:00, Egypt time. */
export function backupDay(now: Date): number {
  const { day, hour } = cairo(now);
  return hour >= RUN_HOUR ? day : day - DAY_MS;
}

/** The Sunday that starts the week `now` belongs to. */
function backupWeek(now: Date): number {
  const day = backupDay(now);
  return day - ((new Date(day).getUTCDay() - WEEKLY_DAY + 7) % 7) * DAY_MS;
}

/** Which backups are still missing, given the newest verified one of each kind. */
export function dueKinds(newest: Record<BackupKind, Date | null>, now: Date): BackupKind[] {
  const due: BackupKind[] = [];
  if (!newest.daily || backupDay(newest.daily) < backupDay(now)) due.push("daily");
  if (!newest.weekly || backupWeek(newest.weekly) < backupWeek(now)) due.push("weekly");
  return due;
}

/** Checks a restored folder against its manifest. Throws with the reason if anything is missing or different. */
export function verifyFolder(folder: string): BackupManifest {
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8")) as BackupManifest;
  const file = path.join(folder, manifest.database.file);
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    for (let n = fs.readSync(fd, chunk); n > 0; n = fs.readSync(fd, chunk)) hash.update(chunk.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  if (hash.digest("hex") !== manifest.database.sha256) throw new Error("the restored database does not match its checksum");
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (db.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("the restored database failed SQLite's integrity check");
    for (const [table, expected] of Object.entries(manifest.database.row_counts)) {
      const { n } = db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}"`).get() as { n: number };
      if (n !== expected) throw new Error(`the restored table ${table} has ${n} rows instead of ${expected}`);
    }
  } finally {
    db.close();
  }
  const uploads = listEntries(folder).filter((e) => e.name.startsWith("uploads/"));
  const bytes = uploads.reduce((n, e) => n + e.size, 0);
  if (uploads.length !== manifest.uploads.files || bytes !== manifest.uploads.bytes) {
    throw new Error(`the restored uploads are ${uploads.length} files and ${bytes} bytes instead of ${manifest.uploads.files} and ${manifest.uploads.bytes}`);
  }
  return manifest;
}

/** Downloads one backup into a new, empty folder, decrypts it and checks it. Returns its checksum. */
export async function restoreBackup(store: ObjectStore, key: string, encryptionKey: Buffer, folder: string): Promise<{ sha256: string; manifest: BackupManifest }> {
  const hash = crypto.createHash("sha256");
  const source = await store.get(key);
  const hashed = (async function* () {
    for await (const chunk of source) {
      hash.update(chunk);
      yield chunk as Buffer;
    }
  })();
  await extractArchive(hashed, encryptionKey, folder);
  // The archive only holds files, so a site without uploads has no folder for them.
  fs.mkdirSync(path.join(folder, "uploads"), { recursive: true });
  return { sha256: hash.digest("hex"), manifest: verifyFolder(folder) };
}

export interface UploadOptions {
  store: ObjectStore;
  encryptionKey: Buffer;
  /** A folder on the same disk for the check. It is created and removed here. */
  workDir: string;
}

/**
 * Encrypts and uploads one backup folder, then downloads, decrypts and checks
 * it. The backup counts only if this returns; otherwise its upload is removed.
 */
export async function uploadBackup(folder: string, stamp: string, kind: BackupKind, options: UploadOptions): Promise<StoredBackup> {
  const { store, encryptionKey, workDir } = options;
  const key = keyOf(kind, stamp);
  if (!KEY.test(key)) throw new Error("unexpected backup name");
  if ((await verifiedBackups(store, kind)).some((b) => b.key === key)) throw new Error(`the ${kind} backup ${stamp} is already stored`);

  const entries = listEntries(folder);
  const size = archiveSize(entries);
  if (size > MAX_UPLOAD_BYTES) throw new Error("the backup is larger than one upload allows (5 GB)");
  if (freeBytes(path.dirname(workDir)) < size + SPARE_BYTES) throw new Error("not enough free space to check the off-site backup");

  const hash = crypto.createHash("sha256");
  const encrypted = encryptedArchive(entries, encryptionKey);
  const archive = Readable.from(
    (async function* () {
      for await (const chunk of encrypted) {
        hash.update(chunk);
        yield chunk;
      }
    })(),
    { objectMode: false }
  );
  try {
    await store.put(key, archive, size);
    const sent = hash.digest("hex");
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
    const { sha256, manifest } = await restoreBackup(store, key, encryptionKey, workDir);
    if (sha256 !== sent) throw new Error("the stored backup is different from what was uploaded");
    const proof = Buffer.from(
      JSON.stringify({ version: 1, verified_at: new Date().toISOString(), bytes: size, sha256, created_at: manifest.created_at, integrity_check: "ok", uploads: manifest.uploads.files }, null, 2) + "\n"
    );
    await store.put(proofOf(key), proof, proof.length);
    return { key, stamp, size };
  } catch (e) {
    // It does not count, so it must not stay behind (the proof may have been
    // stored even if its answer was lost). Older backups are not touched.
    await store.remove(proofOf(key)).catch(() => {});
    await store.remove(key).catch(() => {});
    throw e;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Removes the verified backups of ONE kind beyond the number to keep, oldest
 * first. Only call it right after a new one of that kind was verified.
 */
export async function pruneStored(store: ObjectStore, kind: BackupKind, justVerified: StoredBackup): Promise<string[]> {
  const backups = await verifiedBackups(store, kind);
  if (!backups.some((b) => b.key === justVerified.key)) throw new Error("the new backup is not listed, so nothing was removed");
  const expired = backups.slice(KEEP[kind]).filter((b) => b.key !== justVerified.key && b.key.startsWith(`${kind}/`));
  for (const { key } of expired) {
    await store.remove(key);
    await store.remove(proofOf(key));
  }

  // What interrupted runs left behind: an upload that was never verified, or
  // the proof of a removed backup. Neither counts as a backup. Anything newer
  // than a day is left alone.
  const objects = await store.list(`${kind}/`);
  const keys = new Set(objects.map((o) => o.key));
  for (const { key, modified } of objects) {
    const archive = key.replace(/\.verified\.json$/, "");
    const complete = keys.has(archive) && keys.has(proofOf(archive));
    if (complete || KEY.exec(archive)?.[1] !== kind || !(Date.now() - modified.getTime() > DAY_MS)) continue;
    await store.remove(key);
  }
  return expired.map((b) => b.key);
}

export interface R2Schedule {
  /** "pending" until the first check after a start. */
  state: (now?: number) => "ok" | "pending" | "late";
  /** Makes whatever is due. Never throws. */
  runIfDue: (now?: Date) => Promise<"created" | "not-due" | "running" | "failed">;
}

/** The newest daily backup counts as late after this: a day, plus time for retries. */
export const R2_LATE_MS = 27 * 60 * 60 * 1000;
const GRACE_MS = 2 * 60 * 60 * 1000;

export function createR2Schedule(
  options: UploadOptions & {
    /** Returns the folder of a local backup (database and uploads together) made on this backup day. */
    makeBackup: (now: Date) => Promise<{ folder: string; stamp: string }>;
    onFailure: (reason: string) => void;
    startedAt?: number;
  }
): R2Schedule {
  const startedAt = options.startedAt ?? Date.now();
  let running = false;
  let newest: Record<BackupKind, Date | null> | null = null;

  return {
    state(now = Date.now()) {
      if (newest?.daily && now - newest.daily.getTime() <= R2_LATE_MS) return "ok";
      return now - startedAt < GRACE_MS ? "pending" : "late";
    },
    async runIfDue(now = new Date()) {
      if (running) return "running";
      if (newest && dueKinds(newest, now).length === 0) return "not-due";
      running = true;
      try {
        // Asked again before every run: the backups in R2 are what counts.
        const read = async (kind: BackupKind) => {
          const stamp = (await verifiedBackups(options.store, kind))[0]?.stamp;
          return stamp ? dateOf(stamp) : null;
        };
        newest = { daily: await read("daily"), weekly: await read("weekly") };
        const due = dueKinds(newest, now);
        if (due.length === 0) return "not-due";

        const { folder, stamp } = await options.makeBackup(now);
        for (const kind of due) {
          const stored = await uploadBackup(folder, stamp, kind, options);
          newest[kind] = dateOf(stamp);
          console.log(`[r2] ${kind} backup ${stamp}: ${stored.size} bytes, encrypted, downloaded again and verified`);
          const removed = await pruneStored(options.store, kind, stored);
          if (removed.length) console.log(`[r2] removed ${removed.length} expired ${kind} backup(s)`);
        }
        return "created";
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        console.error(`[r2] failed: ${reason}`);
        options.onFailure(reason);
        return "failed";
      } finally {
        running = false;
      }
    },
  };
}
