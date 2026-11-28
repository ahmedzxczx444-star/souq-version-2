// services/media.ts on its own: content checks, storage limits, and when a
// stored file may be deleted. In-memory database, temporary uploads folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import {
  ensureMediaSchema,
  looksLikeVideo,
  MediaError,
  pruneUnattachedUploads,
  recordFile,
  releaseFiles,
  resolveImages,
  sniffImage,
  storageRefusal,
} from "../services/media";
import { makeTempDir, MP4_BYTES, PNG_BYTES } from "./helpers";

function setup() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE cars (id INTEGER PRIMARY KEY, images TEXT);
    CREATE TABLE parts (id INTEGER PRIMARY KEY, images TEXT);
    CREATE TABLE reels (id INTEGER PRIMARY KEY, video_url TEXT);
    CREATE TABLE dealers (id INTEGER PRIMARY KEY, logo TEXT);
    CREATE TABLE official_offers (id INTEGER PRIMARY KEY, image TEXT);
  `);
  ensureMediaSchema(db);
  const dir = makeTempDir();
  for (const sub of ["cars", "reels", "parts"]) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  const put = (sub: string, name: string, bytes: Buffer = PNG_BYTES) => {
    fs.writeFileSync(path.join(dir, sub, name), bytes);
    return `/uploads/${sub}/${name}`;
  };
  const exists = (url: string) => fs.existsSync(path.join(dir, url.replace(/^\/uploads\//, "")));
  return { db, dir, put, exists };
}

const roomy = { quotaBytesPerDealer: 10 * 1024 * 1024, minFreeBytes: 0 };

test("content is judged by its bytes, not by its name or declared type", () => {
  assert.equal(sniffImage(PNG_BYTES), "image/png");
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1")), "image/webp");
  assert.equal(sniffImage(Buffer.from("<script>alert(1)</script>")), null);
  assert.equal(looksLikeVideo(MP4_BYTES), true);
  assert.equal(looksLikeVideo(Buffer.from("not really a video")), false);
});

test("the per-dealer quota counts what the dealer has stored", () => {
  const { db, dir } = setup();
  recordFile(db, "/uploads/cars/a.png", 1, 900);
  const limits = { quotaBytesPerDealer: 1000, minFreeBytes: 0 };
  assert.equal(storageRefusal(db, dir, limits, 1, 50), null);
  assert.match(storageRefusal(db, dir, limits, 1, 200)!, /storage is full/);
  assert.equal(storageRefusal(db, dir, limits, 2, 200), null, "another dealer's usage does not count");
  assert.match(storageRefusal(db, dir, { quotaBytesPerDealer: 1e12, minFreeBytes: Number.MAX_SAFE_INTEGER }, 1)!, /low on storage/);
});

test("an inline image becomes a file; anything that is not a real image is refused and leaves nothing", () => {
  const { db, dir, exists } = setup();
  const ok = resolveImages(db, dir, roomy, 1, [`data:image/png;base64,${PNG_BYTES.toString("base64")}`], { folder: "cars" });
  assert.equal(ok.images.length, 1);
  assert.ok(exists(ok.images[0]));

  const before = fs.readdirSync(path.join(dir, "cars")).length;
  const disguised = `data:image/png;base64,${Buffer.from("<html>").toString("base64")}`;
  const good = `data:image/png;base64,${PNG_BYTES.toString("base64")}`;
  assert.throws(() => resolveImages(db, dir, roomy, 1, [good, disguised], { folder: "cars" }), MediaError);
  assert.equal(fs.readdirSync(path.join(dir, "cars")).length, before, "the good image written first was removed again");
});

test("a file is deleted only once no record uses it", () => {
  const { db, dir, put, exists } = setup();
  const shared = put("cars", "shared.png");
  const logo = put("cars", "logo.png");
  db.prepare("INSERT INTO cars (images) VALUES (?), (?)").run(JSON.stringify([shared]), JSON.stringify([shared]));
  db.prepare("INSERT INTO dealers (logo) VALUES (?)").run(logo);
  assert.deepEqual(releaseFiles(db, dir, [shared, logo]), [], "both still referenced");
  db.prepare("DELETE FROM cars WHERE id = 1").run();
  assert.deepEqual(releaseFiles(db, dir, [shared]), [], "one listing still uses it");
  db.prepare("DELETE FROM cars").run();
  assert.deepEqual(releaseFiles(db, dir, [shared, "https://example.invalid/x.jpg", "/uploads/../../etc/passwd"]), [shared]);
  assert.equal(exists(shared), false);
  assert.equal(exists(logo), true);
});

test("abandoned uploads are pruned after 48 hours; attached and legacy files are not", () => {
  const { db, dir, put, exists } = setup();
  const abandoned = put("cars", "abandoned.png");
  const attached = put("cars", "attached.png");
  const fresh = put("reels", "fresh.mp4", MP4_BYTES);
  const legacy = put("cars", "legacy.png"); // never recorded in media_files
  recordFile(db, abandoned, 1, 70);
  recordFile(db, attached, 1, 70);
  recordFile(db, fresh, 1, 88);
  db.prepare("UPDATE media_files SET created_at = datetime('now', '-3 days') WHERE url IN (?, ?)").run(abandoned, attached);
  db.prepare("INSERT INTO cars (images) VALUES (?)").run(JSON.stringify([attached]));

  assert.equal(pruneUnattachedUploads(db, dir), 1);
  assert.equal(exists(abandoned), false);
  assert.equal(exists(attached), true);
  assert.equal(exists(fresh), true, "younger than 48 hours");
  assert.equal(exists(legacy), true, "files from before the bookkeeping are never touched");
});
