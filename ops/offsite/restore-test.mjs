// Proves that a backup folder (from services/backup.ts or pull-backup.mjs) can
// be restored: it is verified, copied to a new temporary folder, and this
// repository's server is started on the copy with every external key blank.
// Production is never contacted, the backup is only read, and the temporary
// copy (which holds real account data) is deleted at the end.
//
//   node ops/offsite/restore-test.mjs <backup folder>
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { verifyBackup } from "./pull-backup.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** Resolves to a list of { name, ok, detail }. */
export async function restoreTest(folder) {
  const results = [];
  const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail: String(detail) });

  try {
    verifyBackup(folder);
    check("the backup matches its manifest", true);
  } catch (e) {
    check("the backup matches its manifest", false, e.message);
    return results;
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "souq-restore-"));
  let child;
  try {
    const dbCopy = path.join(work, "automarket.db");
    const uploads = path.join(work, "uploads");
    fs.copyFileSync(path.join(folder, "automarket.db"), dbCopy);
    fs.cpSync(path.join(folder, "uploads"), uploads, { recursive: true });

    const db = new Database(dbCopy, { readonly: true });
    const publicCars = db.prepare("SELECT COUNT(*) n FROM cars JOIN dealers ON dealers.id = cars.dealer_id WHERE dealers.status = 'active' AND cars.status != 'hidden'").get().n;
    const activeDealers = db.prepare("SELECT COUNT(*) n FROM dealers WHERE status = 'active'").get().n;
    const media = db.prepare("SELECT images FROM cars WHERE images LIKE '%/uploads/%'").all()
      .flatMap((row) => { try { return JSON.parse(row.images); } catch { return []; } })
      .filter((url) => typeof url === "string" && url.startsWith("/uploads/"));
    db.close();
    const missing = media.filter((url) => !fs.existsSync(path.join(work, url)));
    check("every uploaded listing photo is in the backup", missing.length === 0, `${media.length - missing.length} of ${media.length}`);

    const port = await freePort();
    child = spawn(process.execPath, [path.join(repo, "node_modules", "tsx", "dist", "cli.mjs"), "server.ts"], {
      cwd: repo,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        NODE_ENV: "test", PORT: String(port), DATABASE_PATH: dbCopy, UPLOADS_DIR: uploads, AUTO_BACKUPS: "false",
        JWT_SECRET: crypto.randomBytes(32).toString("hex"),
        BREVO_API_KEY: "", BREVO_SENDER_EMAIL: "", ALERT_EMAIL: "", RECAPTCHA_SECRET: "", GEMINI_API_KEY: "",
        ADMIN_EMAIL: "", ADMIN_PASSWORD: "", ADMIN_PASSWORD_FORCE_RESET: "", SEED_DEMO_DATA: "", CORS_ORIGINS: "",
        RAILWAY_PROJECT_ID: "", RAILWAY_ENVIRONMENT_NAME: "", RAILWAY_VOLUME_MOUNT_PATH: "",
      },
    });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    const base = `http://127.0.0.1:${port}`;
    let up = false;
    for (let i = 0; i < 300 && child.exitCode === null && !up; i++) {
      up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
      if (!up) await new Promise((r) => setTimeout(r, 200));
    }
    check("the server starts on the restored copy", up, up ? "" : output.slice(-500));
    if (up) {
      const cars = await (await fetch(`${base}/api/cars`)).json();
      const dealers = await (await fetch(`${base}/api/dealers`)).json();
      check("it serves every public listing", cars.length === publicCars, `${cars.length} of ${publicCars}`);
      check("it serves every active dealer", dealers.length === activeDealers, `${dealers.length} of ${activeDealers}`);
      if (media.length > 0) check("it serves an uploaded photo", (await fetch(base + media[0])).ok, media[0]);
    }
  } finally {
    if (child && child.exitCode === null) {
      await new Promise((resolve) => {
        child.once("exit", resolve);
        child.kill();
      });
    }
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  return results;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const folder = process.argv[2];
  if (!folder || !fs.existsSync(path.join(folder, "manifest.json"))) {
    console.log("Usage: node ops/offsite/restore-test.mjs <backup folder with manifest.json>");
    process.exitCode = 2;
  } else {
    const results = await restoreTest(path.resolve(folder));
    for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `: ${r.detail}` : ""}`);
    const passed = results.length > 1 && results.every((r) => r.ok);
    console.log(passed ? "RESTORE TEST: PASSED" : "RESTORE TEST: FAILED");
    process.exitCode = passed ? 0 : 1;
  }
}
