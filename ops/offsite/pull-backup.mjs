// Copies the newest automatic backup (services/backup.ts) from the server to
// this computer and verifies it. Losing the Railway volume then cannot take
// the backups with it.
//
//   node ops/offsite/pull-backup.mjs [config.json]
//
// It only reads on the server: nothing is created, changed or deleted there.
// Locally, every backup gets its own complete folder, the same as on the
// server (database, uploads, manifest). Uploaded files never change, so files
// the previous copy already has are hard-linked instead of downloaded again.
//
// The config file stays outside the repository (default:
// %USERPROFILE%\souq-backups\offsite-config.json):
//   { "project": "<id>", "environment": "<id>", "service": "<id>",
//     "identity": "<optional SSH key path>", "railway": "<optional path to railway.exe>",
//     "destination": "<folder for the copies>" }
//
// Exit code 0 = the newest backup is here and verified (also when it already
// was); 1 = it is not, with the reason in the last line and in last-run.json.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const NAME = /^\d{8}T\d{6}Z$/;
const MAX_AGE_HOURS = 26;
const BATCH_BYTES = 20 * 1024 * 1024;
// Deleted accounts must leave the backups too, so copies are not kept for long.
const KEEP_DAYS = 35;
const KEEP_AT_LEAST = 7;
// A lock this old was left by a run that was cut off: the daily task stops after 2 hours.
const LOCK_EXPIRES_MS = 3 * 3_600_000;

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

function dateOf(name) {
  return new Date(name.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
}

/** A relative path made only of the characters the server uses for uploads, never leaving its folder. */
export function isSafePath(p) {
  return typeof p === "string" && /^[A-Za-z0-9._\-/]+$/.test(p) && !p.startsWith("/") && p.split("/").every((s) => s && s !== "." && s !== "..");
}

// Runs on the server as `node -`, so nothing is written there. `request` is
// added in front of it. The answer travels between two markers as JSON lines.
const REMOTE_SCRIPT = `
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const root = request.root || path.join(path.dirname(process.env.DATABASE_PATH), "backups", "auto");
const out = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
process.stdout.write("SOUQ-BEGIN\\n");
if (request.op === "list") {
  const names = fs.existsSync(root) ? fs.readdirSync(root).filter((n) => /^\\d{8}T\\d{6}Z$/.test(n) && fs.existsSync(path.join(root, n, "manifest.json"))).sort() : [];
  const name = names[names.length - 1] || null;
  const files = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile()) files.push([r, fs.statSync(path.join(dir, e.name)).size]);
    }
  };
  if (name) walk(path.join(root, name), "");
  out({ name, files });
} else {
  for (const rel of request.files) {
    const data = fs.readFileSync(path.join(root, request.name, rel));
    out({ path: rel, sha256: crypto.createHash("sha256").update(data).digest("hex") });
    process.stdout.write(data.toString("base64").replace(/.{1,76}/g, "$&\\n"));
    process.stdout.write("\\n");
  }
}
process.stdout.write("SOUQ-END\\n");
`;

/** The default way to reach the server. Tests pass their own. */
export function railwayRunner(config) {
  const railway = config.railway || path.join(process.env.APPDATA || "", "npm", "node_modules", "@railway", "cli", "bin", "railway.exe");
  for (const key of ["project", "environment", "service"]) {
    if (!/^[0-9a-f-]{36}$/.test(config[key] || "")) throw new Error(`the config file has no valid "${key}" id`);
  }
  const args = ["ssh", ...(config.identity ? ["-i", config.identity] : []), "--project", config.project, "--environment", config.environment, "--service", config.service, "cd /app && node -"];
  return (script) => {
    const run = spawnSync(railway, args, { input: script, encoding: "utf8", maxBuffer: 512 * 1024 * 1024, timeout: 10 * 60 * 1000 });
    if (run.error) throw new Error(`the Railway command could not run: ${run.error.message}`);
    return run.stdout;
  };
}

function ask(runOnServer, request) {
  const output = String(runOnServer(`const request = ${JSON.stringify(request)};\n${REMOTE_SCRIPT}`)).replace(/\r/g, "");
  const begin = output.indexOf("SOUQ-BEGIN\n");
  const end = output.lastIndexOf("SOUQ-END");
  if (begin < 0 || end < begin) throw new Error("the server's answer did not arrive completely (connection or sign-in problem)");
  return output.slice(begin + "SOUQ-BEGIN\n".length, end).split("\n");
}

function localBackups(destination) {
  if (!fs.existsSync(destination)) return [];
  return fs.readdirSync(destination).filter((n) => NAME.test(n) && fs.existsSync(path.join(destination, n, "manifest.json"))).sort();
}

/** Checks one complete local backup folder against its manifest. Throws with the reason if it does not match. */
export function verifyBackup(folder) {
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8"));
  const file = path.join(folder, "automarket.db");
  if (sha256(fs.readFileSync(file)) !== manifest.database.sha256) throw new Error("the database checksum does not match");
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (db.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("the database failed the integrity check");
    for (const [table, expected] of Object.entries(manifest.database.row_counts)) {
      const { n } = db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}"`).get();
      if (n !== expected) throw new Error(`table ${table} has ${n} rows instead of ${expected}`);
    }
  } finally {
    db.close();
  }
  const found = { files: 0, bytes: 0 };
  const walk = (dir) => {
    for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else { found.files += 1; found.bytes += fs.statSync(p).size; }
    }
  };
  walk(path.join(folder, "uploads"));
  if (found.files !== manifest.uploads.files || found.bytes !== manifest.uploads.bytes) {
    throw new Error(`uploads: ${found.files} files and ${found.bytes} bytes instead of ${manifest.uploads.files} and ${manifest.uploads.bytes}`);
  }
  return manifest;
}

/** Local copies to delete: older than 35 days, but never one of the newest 7. */
export function expiredCopies(names, now) {
  const oldest = now.getTime() - KEEP_DAYS * 86_400_000;
  return [...names].sort().reverse().slice(KEEP_AT_LEAST).filter((name) => dateOf(name).getTime() < oldest);
}

/** Lets only one copy run at a time, so two runs cannot touch each other's files. Returns the unlock function. */
function lockFolder(destination) {
  const lock = path.join(destination, ".copying");
  const started = fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
  if (started !== undefined && Date.now() - started > LOCK_EXPIRES_MS) fs.rmSync(lock, { force: true });
  try {
    fs.writeFileSync(lock, `${process.pid}\n`, { flag: "wx" });
  } catch (e) {
    if (e?.code === "EEXIST") throw new Error("another copy is already running (if it was cut off, try again in 3 hours)");
    throw e;
  }
  return () => fs.rmSync(lock, { force: true });
}

export function pullBackup(config, runOnServer, options = {}) {
  const destination = config.destination;
  if (!destination) throw new Error('the config file has no "destination" folder');
  fs.mkdirSync(destination, { recursive: true });
  const unlock = lockFolder(destination);
  try {
    return copyNewest(destination, runOnServer, options);
  } finally {
    unlock();
  }
}

function copyNewest(destination, runOnServer, { now = new Date(), root } = {}) {
  const { name, files } = JSON.parse(ask(runOnServer, { op: "list", root })[0]);
  if (!name) throw new Error("the server has no automatic backup yet");
  if (!NAME.test(name)) throw new Error("the server sent an unexpected backup name");
  const ageHours = (now.getTime() - dateOf(name).getTime()) / 3_600_000;
  if (ageHours > MAX_AGE_HOURS) throw new Error(`the server's newest backup (${name}) is ${Math.round(ageHours)} hours old: automatic backups have stopped`);

  const finished = path.join(destination, name);
  const existing = localBackups(destination);
  if (existing.includes(name)) {
    verifyBackup(finished);
    return { name, downloaded: 0, linked: 0, removed: [] };
  }
  for (const [file, size] of files) {
    if (!isSafePath(file) || !Number.isSafeInteger(size) || size < 0) throw new Error("the server sent an unexpected file name");
  }

  const partial = path.join(destination, `.partial-${name}`);
  fs.rmSync(partial, { recursive: true, force: true });
  fs.mkdirSync(path.join(partial, "uploads"), { recursive: true });
  try {
    const previous = existing[existing.length - 1];
    let linked = 0;
    const missing = [];
    for (const [file, size] of files) {
      const target = path.join(partial, ...file.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const known = previous && file.startsWith("uploads/") ? path.join(destination, previous, ...file.split("/")) : null;
      if (known && fs.existsSync(known) && fs.statSync(known).size === size) {
        fs.linkSync(known, target);
        linked += 1;
      } else missing.push([file, size]);
    }

    for (let i = 0; i < missing.length; ) {
      const batch = [];
      for (let bytes = 0; i < missing.length && (batch.length === 0 || bytes + missing[i][1] <= BATCH_BYTES); i++) {
        batch.push(missing[i][0]);
        bytes += missing[i][1];
      }
      const lines = ask(runOnServer, { op: "read", name, files: batch, root });
      let line = 0;
      for (const file of batch) {
        while (line < lines.length && !lines[line]) line++;
        const header = JSON.parse(lines[line++] || "null");
        if (header?.path !== file) throw new Error("the server's answer does not match the request");
        let encoded = "";
        while (line < lines.length && lines[line]) encoded += lines[line++];
        const data = Buffer.from(encoded, "base64");
        if (sha256(data) !== header.sha256) throw new Error(`${file} was damaged on the way`);
        fs.writeFileSync(path.join(partial, ...file.split("/")), data, { flag: "wx" });
      }
    }

    verifyBackup(partial);
    fs.renameSync(partial, finished);
    const removed = expiredCopies(localBackups(destination), now);
    for (const old of removed) fs.rmSync(path.join(destination, old), { recursive: true, force: true });
    return { name, downloaded: missing.length, linked, removed };
  } catch (e) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw e;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const configFile = process.argv[2] || path.join(os.homedir(), "souq-backups", "offsite-config.json");
  let config = {};
  const record = (ok, message) => {
    console.log(`${ok ? "OK" : "FAILED"}: ${message}`);
    try {
      if (config.destination) fs.writeFileSync(path.join(config.destination, "last-run.json"), JSON.stringify({ at: new Date().toISOString(), ok, message }, null, 2) + "\n");
    } catch { /* the exit code still reports the result */ }
    process.exitCode = ok ? 0 : 1;
  };
  try {
    config = JSON.parse(fs.readFileSync(configFile, "utf8"));
    const r = pullBackup(config, railwayRunner(config));
    record(true, `backup ${r.name} is verified here (${r.downloaded} file(s) downloaded, ${r.linked} already here${r.removed.length ? `, ${r.removed.length} expired copy removed` : ""})`);
  } catch (e) {
    record(false, e instanceof Error ? e.message : String(e));
  }
}
