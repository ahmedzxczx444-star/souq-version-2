// Works with the encrypted backups in Cloudflare R2 (services/r2Backup.ts).
//
//   npx tsx ops/r2/r2-backups.ts new-key            make an encryption key (shown once)
//   npx tsx ops/r2/r2-backups.ts list               the verified backups
//   npx tsx ops/r2/r2-backups.ts restore <backup> <new folder>
//                                                   download, decrypt and check one backup
//                                                   <backup> is a name from `list`, or "latest"
//
// `list` and `restore` read R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY and BACKUP_ENCRYPTION_KEY from the environment. Use a
// read-only R2 token here. Nothing is ever changed or deleted in R2, and a
// restore only goes into a folder that does not exist yet, never over live
// data. Then test it: node ops/offsite/restore-test.mjs <folder>
//
// Without the encryption key, the backups cannot be opened by anyone.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseBackupKey } from "../../services/backupArchive";
import { createObjectStore, ObjectStore } from "../../services/objectStore";
import { restoreBackup, verifiedBackups } from "../../services/r2Backup";

export async function listAll(store: ObjectStore) {
  return [...(await verifiedBackups(store, "daily")), ...(await verifiedBackups(store, "weekly"))];
}

/** Restores one verified backup into `folder`, which must not exist yet. Leaves nothing behind if it fails. */
export async function restoreTo(store: ObjectStore, wanted: string, encryptionKey: Buffer, folder: string) {
  if (fs.existsSync(folder)) throw new Error("the folder already exists: choose a new one");
  const backups = await listAll(store);
  const backup = wanted === "latest" ? [...backups].sort((a, b) => (a.stamp < b.stamp ? 1 : -1))[0] : backups.find((b) => b.key === wanted);
  if (!backup) throw new Error("there is no verified backup with that name (see `list`)");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  try {
    const { manifest } = await restoreBackup(store, backup.key, encryptionKey, folder);
    return { key: backup.key, manifest };
  } catch (e) {
    fs.rmSync(folder, { recursive: true, force: true });
    throw e;
  }
}

async function main([command, wanted, folder]: string[]) {
  if (command === "new-key") {
    console.log(crypto.randomBytes(32).toString("base64"));
    console.error("Save this key in a password manager AND a second safe place before using it. It is not stored anywhere else.");
    return;
  }
  if (command !== "list" && !(command === "restore" && wanted && folder)) {
    console.error("Usage: r2-backups.ts new-key | list | restore <backup or latest> <new folder>");
    process.exitCode = 2;
    return;
  }
  const value = (name: string) => {
    const text = (process.env[name] || "").trim();
    if (!text) throw new Error(`${name} is not set`);
    return text;
  };
  const store = createObjectStore({
    endpoint: `https://${value("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
    bucket: value("R2_BUCKET"),
    accessKeyId: value("R2_ACCESS_KEY_ID"),
    secretAccessKey: value("R2_SECRET_ACCESS_KEY"),
  });
  if (command === "list") {
    const backups = await listAll(store);
    for (const b of backups) console.log(`${b.key}  ${b.size} bytes`);
    console.log(`${backups.length} verified backup(s)`);
    return;
  }
  const key = parseBackupKey(value("BACKUP_ENCRYPTION_KEY"));
  if (!key) throw new Error("BACKUP_ENCRYPTION_KEY is not a valid key");
  const target = path.resolve(folder);
  const { key: restored, manifest } = await restoreTo(store, wanted, key, target);
  const rows = Object.values(manifest.database.row_counts).reduce((a, b) => a + b, 0);
  console.log(`RESTORED AND VERIFIED: ${restored}, made ${manifest.created_at}`);
  console.log(`${Object.keys(manifest.database.row_counts).length} tables, ${rows} rows, ${manifest.uploads.files} uploaded file(s)`);
  console.log("This folder holds personal data and is NOT encrypted: delete it when you are done.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`FAILED: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  });
}
