// Changes the administrator's sign-in address and nothing else: the account
// keeps its id, password, role, sessions and history. Run it inside the
// running service, after a new verified backup (docs/OPERATIONS-RUNBOOK.md, 5):
//
//   NEW_ADMIN_EMAIL=<address> npx tsx services/changeAdminEmail.ts           only checks
//   NEW_ADMIN_EMAIL=<address> npx tsx services/changeAdminEmail.ts --apply   makes the change
//
// It refuses while ADMIN_PASSWORD or ADMIN_PASSWORD_FORCE_RESET is set. At the
// next start, the server would otherwise create a SECOND administrator for the
// old ADMIN_EMAIL, or replace the password. Addresses are never printed.
import path from "path";
import { fileURLToPath } from "url";
import Database from "better-sqlite3";
import validator from "validator";

/** Checks everything and, with `apply`, changes the address. Throws, changing nothing, if anything is unsafe. */
export function changeAdminEmail(
  db: Database.Database,
  newAddress: string,
  env: NodeJS.ProcessEnv,
  apply: boolean
): { adminId: number; changed: boolean } {
  if ((env.ADMIN_PASSWORD || "").trim() || (env.ADMIN_PASSWORD_FORCE_RESET || "").trim()) {
    throw new Error("remove ADMIN_PASSWORD and ADMIN_PASSWORD_FORCE_RESET from the server settings first, and restart it");
  }
  const raw = newAddress.trim().toLowerCase();
  // Stored the way sign-in writes it, or the administrator could not sign in.
  const address = validator.isEmail(raw) ? validator.normalizeEmail(raw) : false;
  if (!address) throw new Error("NEW_ADMIN_EMAIL is not a valid email address");
  if (address !== raw) throw new Error("use the address without dots or a + part: sign-in writes it that way");

  const run = db.transaction(() => {
    const admins = db.prepare("SELECT id, email, is_verified FROM users WHERE role = 'super_admin'").all() as { id: number; email: string; is_verified: number }[];
    if (admins.length !== 1) throw new Error(`there are ${admins.length} administrators; this only works with exactly one`);
    const admin = admins[0];
    if (admin.is_verified !== 1) throw new Error("the administrator account is not active");
    if (admin.email.toLowerCase() === address) return { adminId: admin.id, changed: false };
    const taken = db.prepare("SELECT id FROM users WHERE lower(email) = ?").get(address);
    if (taken) throw new Error("another account already uses that address; nothing was changed");
    if (!apply) return { adminId: admin.id, changed: false };
    const { changes } = db
      .prepare("UPDATE users SET email = ? WHERE id = ? AND role = 'super_admin' AND email = ?")
      .run(address, admin.id, admin.email);
    if (changes !== 1) throw new Error("the administrator changed at the same time; nothing was changed");
    return { adminId: admin.id, changed: true };
  });
  return run.immediate();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  let db: Database.Database | undefined;
  try {
    if (!process.env.DATABASE_PATH) throw new Error("DATABASE_PATH is not set");
    db = new Database(process.env.DATABASE_PATH, { fileMustExist: true });
    const apply = process.argv.includes("--apply");
    const { adminId, changed } = changeAdminEmail(db, process.env.NEW_ADMIN_EMAIL || "", process.env, apply);
    if (changed) console.log(`CHANGED: the address of administrator ${adminId}. Now sign in with the new address and the same password.`);
    else console.log(apply ? `NOT NEEDED: administrator ${adminId} already uses that address.` : `CHECKED: it is safe for administrator ${adminId}. Nothing was changed. Add --apply to make the change.`);
  } catch (e) {
    console.error(`NOT CHANGED: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}
