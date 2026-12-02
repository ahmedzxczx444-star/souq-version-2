// Changing the administrator's address (services/changeAdminEmail.ts), on
// throwaway databases only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";
import Database from "better-sqlite3";
import { changeAdminEmail } from "../services/changeAdminEmail";
import { api, createDealer, makeTempDir, startTestServer, withDb } from "./helpers";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const NEW = "owner.new@example.com";
function database() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE, password TEXT, role TEXT, is_verified INTEGER, token_version INTEGER DEFAULT 3);
    INSERT INTO users (id, email, password, role, is_verified) VALUES
      (1, 'admin@old.example', 'hash-1', 'super_admin', 1), (2, 'dealer@example.com', 'hash-2', 'dealer', 1),
      (3, 'deleted-3-1@deleted.invalid', 'hash-3', 'user', 0)`);
  const rows = () => db.prepare("SELECT * FROM users ORDER BY id").all() as any[];
  return { db, rows };
}

describe("changing the administrator's address", () => {
  test("only the address changes; without --apply nothing does", () => {
    const { db, rows } = database();
    const before = rows();
    assert.deepEqual(changeAdminEmail(db, NEW, {}, false), { adminId: 1, changed: false });
    assert.deepEqual(rows(), before);
    assert.deepEqual(changeAdminEmail(db, ` ${NEW.toUpperCase()} `, {}, true), { adminId: 1, changed: true });
    assert.deepEqual(rows(), [{ ...before[0], email: NEW }, before[1], before[2]]);
    assert.deepEqual(changeAdminEmail(db, NEW, {}, true), { adminId: 1, changed: false }, "running it again changes nothing");
  });

  test("anything unsafe is refused and changes nothing", () => {
    const { db, rows } = database();
    const before = rows();
    const refuse = (address: string, env: Record<string, string>, reason: RegExp) =>
      assert.throws(() => changeAdminEmail(db, address, env as NodeJS.ProcessEnv, true), reason);
    refuse(NEW, { ADMIN_PASSWORD: "still-here" }, /remove ADMIN_PASSWORD/);
    refuse(NEW, { ADMIN_PASSWORD_FORCE_RESET: "true" }, /remove ADMIN_PASSWORD/);
    refuse("DEALER@example.com", {}, /another account already uses/);
    refuse("not-an-address", {}, /not a valid/);
    refuse("first.last@gmail.com", {}, /without dots/);
    refuse("name+admin@gmail.com", {}, /without dots/);
    assert.deepEqual(rows(), before);
    db.exec("UPDATE users SET role = 'super_admin' WHERE id = 2");
    refuse(NEW, {}, /there are 2 administrators/);
    db.exec("UPDATE users SET role = 'dealer' WHERE id IN (1, 2)");
    refuse(NEW, {}, /there are 0 administrators/);
  });

  test("on a real server: same account, same password, and restarts never create a second administrator", async () => {
    const first = await startTestServer();
    dirs.push(first.dir);
    const { adminEmail: oldAddress, adminPassword: password } = first;
    const dealer = createDealer(first, "active");
    const dealerBefore = withDb(first, (db) => db.prepare("SELECT * FROM users WHERE id = ?").get(dealer.id));
    const admin = withDb(first, (db) => db.prepare("SELECT * FROM users WHERE role = 'super_admin'").get()) as any;
    await first.stop();

    // The way it is run in production: as a command, with the server's own database path.
    const run = (args: string[], env: Record<string, string> = {}) =>
      spawnSync(process.execPath, ["--import", "tsx", "services/changeAdminEmail.ts", ...args], {
        encoding: "utf8",
        env: { ...process.env, ADMIN_PASSWORD: "", ADMIN_PASSWORD_FORCE_RESET: "", DATABASE_PATH: first.dbPath, NEW_ADMIN_EMAIL: NEW, ...env },
      });
    assert.equal(run(["--apply"], { ADMIN_PASSWORD: password }).status, 1);
    assert.match(run([]).stdout, /^CHECKED: .* Nothing was changed/);
    const applied = run(["--apply"]);
    assert.equal(applied.status, 0, applied.stderr);
    assert.match(applied.stdout, /^CHANGED: /);
    assert.ok(!(applied.stdout + applied.stderr).includes("@"), "no address is printed");

    // Restarted twice without ADMIN_PASSWORD, with the new ADMIN_EMAIL and then without any.
    for (const env of [{ ADMIN_EMAIL: NEW, ADMIN_PASSWORD: "" }, { ADMIN_EMAIL: "", ADMIN_PASSWORD: "" }]) {
      const server = await startTestServer({ dir: first.dir, env });
      const admins = withDb(server, (db) => db.prepare("SELECT * FROM users WHERE role = 'super_admin'").all()) as any[];
      assert.deepEqual(admins, [{ ...admin, email: NEW }], "everything else about the account is the same");
      const login = await api(server, "POST", "/api/auth/login", { body: { email: NEW, password } });
      assert.equal(login.status, 200);
      assert.equal((await api(server, "GET", "/api/admin/stats", { token: login.json.token })).status, 200);
      assert.equal((await api(server, "POST", "/api/auth/login", { body: { email: oldAddress, password } })).status, 401);
      assert.deepEqual(withDb(server, (db) => db.prepare("SELECT * FROM users WHERE id = ?").get(dealer.id)), dealerBefore);
      await server.stop();
    }
    assert.ok(fs.existsSync(path.join(first.dir, "test.db")));
  });
});
