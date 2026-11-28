// Uploaded media: who may upload, how much, what the bytes must be, and when a
// stored file can go. Files live under UPLOADS_DIR on the same volume as the
// database, so every rule here also protects the database from a full disk.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import type Database from "better-sqlite3";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_LOGO_BYTES = 2 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const MAX_IMAGES_PER_LISTING = 10;

const MB = 1024 * 1024;

export interface MediaLimits {
  /** Bytes one dealer may keep uploaded. */
  quotaBytesPerDealer: number;
  /** Uploads stop while the volume has less free space than this. */
  minFreeBytes: number;
}

export function mediaLimitsFromEnv(env: NodeJS.ProcessEnv = process.env): MediaLimits {
  const mb = (name: string, fallback: number) => {
    const n = Number((env[name] || "").trim());
    return Number.isFinite(n) && n > 0 ? n * MB : fallback * MB;
  };
  return {
    quotaBytesPerDealer: mb("UPLOAD_QUOTA_MB_PER_DEALER", 500),
    minFreeBytes: mb("UPLOAD_MIN_FREE_MB", 512),
  };
}

/** Additive table: one row per file this server stored for a dealer. */
export function ensureMediaSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS media_files (
      url TEXT PRIMARY KEY,
      dealer_id INTEGER NOT NULL,
      bytes INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_media_files_dealer ON media_files(dealer_id);
  `);
}

// ---------------------------------------------------------------- content ---

const IMAGE_EXT: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };

/** The image type the bytes really are (JPEG, PNG or WebP), or null. */
export function sniffImage(head: Buffer): string | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head.length >= 12 && head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** MP4 and QuickTime files start with an ISO base media box ("ftyp", or "moov"/"mdat"/... in older .mov files). */
export function looksLikeVideo(head: Buffer): boolean {
  if (head.length < 8) return false;
  return ["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"].includes(head.toString("ascii", 4, 8));
}

export function readHead(file: string, bytes = 16): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

// ----------------------------------------------------------- bookkeeping ---

export function removeQuietly(files: Iterable<string | undefined | null>) {
  for (const f of files) {
    if (!f) continue;
    try { fs.unlinkSync(f); } catch { /* already gone */ }
  }
}

const UPLOADED_URL = /^\/uploads\/(cars|reels|parts)\/([A-Za-z0-9._-]+)$/;

/** Absolute path of a file this server stored, or null for anything else. */
export function uploadedPath(uploadsDir: string, url: unknown): string | null {
  if (typeof url !== "string") return null;
  const m = UPLOADED_URL.exec(url);
  return m ? path.join(uploadsDir, m[1], m[2]) : null;
}

export function dealerUsageBytes(db: Database.Database, dealerId: number): number {
  return (db.prepare("SELECT COALESCE(SUM(bytes), 0) b FROM media_files WHERE dealer_id = ?").get(dealerId) as { b: number }).b;
}

export function freeBytes(dir: string): number {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return Number.POSITIVE_INFINITY; // statfs unavailable: do not block uploads on it
  }
}

/** Why this dealer may not store `incoming` more bytes now, or null. */
export function storageRefusal(db: Database.Database, uploadsDir: string, limits: MediaLimits, dealerId: number, incoming = 0): string | null {
  if (freeBytes(uploadsDir) - incoming < limits.minFreeBytes) return "Uploads are paused: the server is low on storage. Please try again later.";
  if (dealerUsageBytes(db, dealerId) + incoming > limits.quotaBytesPerDealer) {
    return `Your media storage is full (${Math.round(limits.quotaBytesPerDealer / MB)} MB). Delete old listings or reels to free space.`;
  }
  return null;
}

export function recordFile(db: Database.Database, url: string, dealerId: number, bytes: number) {
  db.prepare("INSERT OR REPLACE INTO media_files (url, dealer_id, bytes) VALUES (?, ?, ?)").run(url, dealerId, bytes);
}

/** The dealer that uploaded a file, if this server recorded one. */
export function fileOwner(db: Database.Database, url: string): number | null {
  const row = db.prepare("SELECT dealer_id FROM media_files WHERE url = ?").get(url) as { dealer_id: number } | undefined;
  return row ? row.dealer_id : null;
}

/** Whether any record still points at this uploaded file. */
export function isReferenced(db: Database.Database, url: string): boolean {
  const like = `%"${url}"%`;
  const has = (table: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
  if (db.prepare("SELECT 1 FROM cars WHERE images LIKE ? LIMIT 1").get(like)) return true;
  if (has("parts") && db.prepare("SELECT 1 FROM parts WHERE images LIKE ? LIMIT 1").get(like)) return true;
  if (db.prepare("SELECT 1 FROM reels WHERE video_url = ? LIMIT 1").get(url)) return true;
  if (db.prepare("SELECT 1 FROM dealers WHERE logo = ? LIMIT 1").get(url)) return true;
  if (has("official_offers") && db.prepare("SELECT 1 FROM official_offers WHERE image = ? LIMIT 1").get(url)) return true;
  return false;
}

/**
 * Deletes the uploaded files among `urls` that no record uses any more.
 * Call after the transaction that dropped the references has committed.
 */
export function releaseFiles(db: Database.Database, uploadsDir: string, urls: Iterable<unknown>): string[] {
  const removed: string[] = [];
  for (const url of new Set(urls)) {
    const file = uploadedPath(uploadsDir, url);
    if (!file || isReferenced(db, url as string)) continue;
    removeQuietly([file]);
    db.prepare("DELETE FROM media_files WHERE url = ?").run(url);
    removed.push(url as string);
  }
  return removed;
}

/**
 * Removes files this server recorded that were uploaded but never attached to
 * a listing, reel, part, logo or offer within `olderThanHours` (an abandoned
 * form). Only rows of media_files are considered: files from before this
 * bookkeeping existed are never touched.
 */
export function pruneUnattachedUploads(db: Database.Database, uploadsDir: string, olderThanHours = 48): number {
  const rows = db
    .prepare("SELECT url FROM media_files WHERE created_at < datetime('now', ?)")
    .all(`-${olderThanHours} hours`) as { url: string }[];
  return releaseFiles(db, uploadsDir, rows.map((r) => r.url)).length;
}

// --------------------------------------------------------------- images ---

function newName(prefix: string, ext: string) {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`;
}

export class MediaError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

/**
 * Stores a `data:image/...;base64,` value as a file and returns its /uploads URL.
 * The decoded bytes must really be a JPEG, PNG or WebP image.
 */
export function storeDataUrlImage(
  db: Database.Database,
  uploadsDir: string,
  limits: MediaLimits,
  dealerId: number,
  dataUrl: string,
  options: { folder: "cars" | "parts"; maxBytes?: number }
): string {
  const m = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) throw new MediaError("Images must be JPEG, PNG or WebP");
  const bytes = Buffer.from(m[2], "base64");
  const max = options.maxBytes ?? MAX_IMAGE_BYTES;
  if (bytes.length === 0) throw new MediaError("Empty image");
  if (bytes.length > max) throw new MediaError(`Each image must be ${Math.round(max / MB)} MB or smaller`);
  const type = sniffImage(bytes.subarray(0, 16));
  if (!type) throw new MediaError("Images must be JPEG, PNG or WebP");
  const refusal = storageRefusal(db, uploadsDir, limits, dealerId, bytes.length);
  if (refusal) throw new MediaError(refusal, 413);
  const name = newName(options.folder === "parts" ? "part" : "car", IMAGE_EXT[type]);
  const dir = path.join(uploadsDir, options.folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), bytes, { flag: "wx" });
  const url = `/uploads/${options.folder}/${name}`;
  recordFile(db, url, dealerId, bytes.length);
  return url;
}

/**
 * The image list a listing will store, from what a client sent:
 *  - an image already on this record is kept as it is (older listings may hold
 *    external or inline images);
 *  - an uploaded `/uploads/cars|parts/...` file is accepted if it exists and was
 *    not uploaded by another dealer;
 *  - a `data:image/...` value is stored as a file (website forms send these);
 *  - anything else (other websites, javascript:, objects) is refused.
 * `created` lists files written by this call, to remove if the save fails.
 */
export function resolveImages(
  db: Database.Database,
  uploadsDir: string,
  limits: MediaLimits,
  dealerId: number,
  input: unknown,
  options: { existing?: string[]; folder: "cars" | "parts"; min?: number; max?: number }
): { images: string[]; created: string[] } {
  const min = options.min ?? 1;
  const max = options.max ?? MAX_IMAGES_PER_LISTING;
  if (!Array.isArray(input)) throw new MediaError(min > 0 ? "At least 1 image is required" : "Images must be a list");
  if (input.length < min) throw new MediaError(`At least ${min} image is required`);
  if (input.length > max) throw new MediaError(`Maximum ${max} images allowed`);
  const existing = new Set(options.existing ?? []);
  const created: string[] = [];
  const images: string[] = [];
  try {
    for (const item of input) {
      if (typeof item !== "string" || !item) throw new MediaError("Invalid image");
      if (existing.has(item)) {
        images.push(item);
      } else if (item.startsWith("data:")) {
        const url = storeDataUrlImage(db, uploadsDir, limits, dealerId, item, { folder: options.folder });
        created.push(url);
        images.push(url);
      } else {
        const file = /^\/uploads\/(cars|parts)\//.test(item) ? uploadedPath(uploadsDir, item) : null;
        if (!file || !fs.existsSync(file)) throw new MediaError("Invalid image: upload the photo first");
        const owner = fileOwner(db, item);
        if (owner !== null && owner !== dealerId) throw new MediaError("Invalid image: upload the photo first");
        images.push(item);
      }
    }
    return { images, created };
  } catch (e) {
    discardCreated(db, uploadsDir, created);
    throw e;
  }
}

/** Undo files written by resolveImages / storeDataUrlImage when the save fails. */
export function discardCreated(db: Database.Database, uploadsDir: string, urls: string[]) {
  for (const url of urls) {
    removeQuietly([uploadedPath(uploadsDir, url)]);
    db.prepare("DELETE FROM media_files WHERE url = ?").run(url);
  }
}

/** A dealer logo: kept as is, an uploaded file, a DiceBear default, or a data URL stored as a file. */
export function resolveLogo(
  db: Database.Database,
  uploadsDir: string,
  limits: MediaLimits,
  dealerId: number,
  input: unknown,
  current: string | null | undefined
): { logo: string | null; created: string[] } {
  if (input === undefined || input === null || input === "") return { logo: input === undefined ? current ?? null : null, created: [] };
  if (typeof input !== "string") throw new MediaError("Invalid logo");
  if (input === current) return { logo: input, created: [] };
  if (input.startsWith("data:")) {
    const url = storeDataUrlImage(db, uploadsDir, limits, dealerId, input, { folder: "cars", maxBytes: MAX_LOGO_BYTES });
    return { logo: url, created: [url] };
  }
  if (/^https:\/\/api\.dicebear\.com\/[A-Za-z0-9._~\/?=&%-]+$/.test(input)) return { logo: input, created: [] };
  const file = uploadedPath(uploadsDir, input);
  if (file && fs.existsSync(file)) {
    const owner = fileOwner(db, input);
    if (owner === null || owner === dealerId) return { logo: input, created: [] };
  }
  throw new MediaError("Invalid logo");
}
