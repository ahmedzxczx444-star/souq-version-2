# Asuaq Cars operations runbook

Procedures for the production service on Railway. **Every step marked
"owner approval" changes production and must not be run without the owner's
explicit go-ahead for that step.** Nothing in this file is run automatically.

Production facts (read-only audit, 27 Nov 2026): service `souq-version-2`,
volume `souq-version-2-volume` (5 GB) mounted at `/data`, database
`/data/automarket.db` (SQLite, rollback journal), uploads in `/data/uploads`,
deploys from GitHub `main`. The database, every uploaded file and the
on-volume backups share that one volume.

## 1. Backups

Targets: **RPO 24 hours** (at most one day of changes lost) and **RTO 1 hour**
(service back within an hour of deciding to restore).

| Layer | What | How often | Kept | Status |
| --- | --- | --- | --- | --- |
| Railway volume backups | Whole `/data` volume (database, uploads, `backups/`) | Daily | 7 daily + 4 weekly | **Not verified: needs owner approval to enable** |
| Application backup | Consistent SQLite copy + uploads archive + manifest in `/data/backups` | Daily, and before every deploy or data change | 14 days on the volume | Tooling exists (`C:\Users\dell\souq-backups\tools-v2`); run manually so far |
| Off-volume copy | The application backup downloaded and verified on a PC, then copied to a second place (external drive or cloud storage) | Weekly, and before any data change | 8 weeks | Last done 17 Oct 2026 |

### 1.1 Application backup (owner approval: writes three new files in `/data/backups`)

Git Bash, from `C:\Users\dell\souq-backups\tools-v2` (see its README):

```bash
export SOUQ_RAILWAY_PROJECT=<project id> SOUQ_RAILWAY_ENVIRONMENT=<environment id> SOUQ_RAILWAY_SERVICE=<service id>
bash inspect.sh          # read-only: volume mounted, server holds /data/automarket.db, free space
bash run-backup.sh       # SQLite online backup (consistent), uploads tar.gz, manifest with SHA-256s
bash download.sh <file> <sha256>       # database, uploads archive, manifest
node verify-local.cjs <folder>/manifest-<stamp>.json <manifest sha256>
node restore-test.cjs <folder>/manifest-<stamp>.json
```

The backup is consistent because it uses SQLite's online backup API on a
read-only connection, and the manifest records `integrity_check`, the schema
hash and row counts. A backup counts only after `verify-local.cjs` passes on
the PC and the files are copied to a second place. Never delete or overwrite
an existing backup; each run writes new, time-stamped files.

### 1.2 Railway checklist (owner approval)

1. Railway dashboard → project `charismatic-ambition` → service `souq-version-2` → Volume → **Backups**: enable a daily schedule; set retention (7 daily, 4 weekly).
2. Confirm the first scheduled backup appears the next day.
3. Restore drill once a quarter: restore the newest volume backup **into a staging service** (section 3), never over production, and check counts against the newest manifest.
4. Watch volume usage: uploads pause at `UPLOAD_MIN_FREE_MB` (default 512 MB free). Grow the volume before it gets there.

## 2. Disaster recovery

| Situation | Action |
| --- | --- |
| Bad deploy, data intact | Railway → Deployments → redeploy the previous successful deployment. Data is on the volume and survives. |
| Database damaged or wrongly changed | 1) Stop writes: put the service in maintenance (scale to 0 or redeploy with a maintenance flag). 2) Take a copy of the damaged file for analysis. 3) Restore the newest verified backup file to `/data/automarket.db` (and `/data/uploads` from its archive if needed). 4) Start the service; check `/api/health`, log in as admin, check counts against the manifest. |
| Volume lost | Create a new volume at `/data`, restore the Railway volume backup (or the newest off-volume copy), redeploy. The server refuses to start on an empty database without `SEED_DEMO_DATA`, which protects against starting on the wrong volume. |
| Secret leaked (JWT, Brevo, Gemini) | Rotate it in Railway variables (owner approval) and redeploy. A new `JWT_SECRET` signs everyone out. |

Every restore needs owner approval and is announced to dealers if data is lost.

## 3. Staging environment (proposal, owner approval to create)

- A second Railway **environment** `staging` in the same project, with its own `souq-version-2` service, **its own volume** at `/data`, and its own variables.
- Deploys from a `staging` branch; production keeps deploying from `main` only after staging passes.
- Variables: its own `JWT_SECRET`; `SEED_DEMO_DATA=true`; `ADMIN_EMAIL`/`ADMIN_PASSWORD` for a staging-only admin; Brevo key restricted to test recipients or a separate sender; no production secrets.
- Never copy production data into staging, except an anonymised restore drill that is deleted afterwards.
- The mobile app points at staging with `--dart-define=API_BASE_URL=https://<staging domain>` for test builds.

## 4. Administrator account migration (F-00, F-13; owner approval)

The only administrator uses `admin@automarket.com`, a domain the owner does not
control. Since this remediation, administrators can no longer reset their
password by email, so the address is no longer a takeover path, but the
account still needs an address the owner controls.

1. Choose an owner-controlled address on `souq-elsyrat.com` (or another domain the owner controls) and confirm mail arrives there.
2. Take and verify a backup (section 1.1).
3. Update the admin row's email to the new address (one `UPDATE users SET email = ? WHERE role = 'super_admin'`, run once, inside the container, after the backup). Then set Railway `ADMIN_EMAIL` to the same new address, so the startup bootstrap recognises the account. The order matters: changing the variable first would create a second administrator.
4. Log in with the new address and the current password; change the password in the dashboard.
5. Remove `ADMIN_PASSWORD` and `ADMIN_PASSWORD_FORCE_RESET` from Railway variables; redeploy; confirm the log shows no reset and the admin can still log in.
6. Recovery from now on: set `ADMIN_PASSWORD` + `ADMIN_PASSWORD_FORCE_RESET=true` temporarily, redeploy, log in, remove both again.

## 5. Demo content and test accounts (F-03, F-17; owner approval)

Read-only audit, record ids only:

| What | Ids |
| --- | --- |
| Demo dealers (public, "verified" badges, invented ratings) | dealers 1, 2, 3, 4 (user accounts 2, 3, 4, 5) |
| Their listings | cars 1–10 (stock photos) |
| Their reels | reels 1, 2 (external stock videos) |
| Unverified accounts on test-style domains | users 6, 7, 8, 9, 11 |
| One verified account on a test-style domain | not listed: the owner decides whether it is a real person |
| Pending dealer, not demo, no listings | dealer 14: owner decides whether to approve or reject |

Options for the demo dealers, after a verified backup:

- **Hide, keep for internal testing (recommended before launch):** Admin dashboard → dealers → *Suspend* each of dealers 1–4. Their page, listings and reels leave the site at once; the records stay; *Approve* brings them back.
- **Remove for good:** Admin dashboard → dealers → *Delete* each of dealers 1–4. Since this remediation this erases each dealer in one transaction (listings hidden, reels, follows and ratings removed, account closed) and cannot be undone except from a backup.

Test accounts 6, 7, 8, 9, 11: Admin dashboard → users → *Delete* (now works for accounts with history; the account is erased and closed).

## 6. Bot protection (F-11; owner decision)

`RECAPTCHA_SECRET` must stay **unset** while the mobile app has no captcha:
when it is set, every login and registration without a reCAPTCHA token is
refused, which would lock app users out. What protects the sign-up and login
endpoints today:

- 5 requests per minute per IP on every auth route (cannot be raised in production);
- verification emails: 5 per hour per address and per IP, one per address per 60 s (fixed in this remediation; it never applied before);
- sign-up codes only for addresses with a pending registration; no change-email codes.

Remaining exposure: distributed bots (many IPs) can still create unverified
registrations and request up to 5 codes per hour per address. To close it:
add a bot check that the app can also pass (for example Google Play Integrity
or Firebase App Check on Android, plus reCAPTCHA on the website with separate
rules per client). That is a separate project needing the owner's credentials
in the Google consoles.

## 7. Storage limits

- Each dealer may keep up to `UPLOAD_QUOTA_MB_PER_DEALER` (default 500 MB) of uploads; over it, uploads are refused with a clear message.
- All uploads pause while the volume has less than `UPLOAD_MIN_FREE_MB` (default 512 MB) free, so the database never runs out of space.
- Files uploaded but never attached to a listing, reel, part, logo or offer are removed after 48 hours (only files recorded since this remediation).
- Deleting a listing, part or reel deletes its files once nothing else uses them.

With a 5 GB volume these defaults are sized for launch; grow the volume
before many dealers approach their quota.
