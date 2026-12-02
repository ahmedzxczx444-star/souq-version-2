# Asuaq Cars operations runbook

How to run, protect and recover the production service. This repository is
public: never write secrets, email addresses, internal IDs or account details
here. Current facts are in
[PRODUCTION-INFRASTRUCTURE-REPORT.md](PRODUCTION-INFRASTRUCTURE-REPORT.md);
launch steps are in [LAUNCH-PLAYBOOK.md](LAUNCH-PLAYBOOK.md).

## 0. The production data rule

**All existing production data stays exactly as it is, including demo and test
records.** Do not delete, hide, suspend, edit or "clean up" existing accounts,
dealers, listings, reels, badges or files. Do not run seed, cleanup or test
scripts against production, and do not create test records there. No step in
this file is an exception. Only the owner can change this rule.

When checking production, do not open existing listings or reels: that adds to
their view counts. Use the home page, the public lists, a listing number that
does not exist, or `node ops/monitoring/check-site.mjs full`.

Every step marked **(owner)** changes production, or needs the owner's own
accounts. Do it only with the owner's clear approval for that step.

## 1. Backups

Railway's own volume backups **are not available on the current plan** (Hobby:
the limit is 0 backups). Backups therefore come from the application.

| Layer | What | When | Kept |
| --- | --- | --- | --- |
| Automatic (`services/backup.ts`, part of the server) | Consistent SQLite copy, checked with `integrity_check`, plus every uploaded file and a manifest (checksum, row counts) in `/data/backups/auto/<UTC time>/` | About every 24 hours. The first runs one minute after a start if none is recent; failures are retried every hour | The newest 7, plus the newest of each of the previous 4 weeks (Monday to Sunday, UTC) |
| Off-site copy (`ops/offsite/`) | The newest automatic backup, downloaded and verified on another computer | Daily, once the owner installs the task (1.2) | 35 days, and always at least the newest 7 |
| **Encrypted, in Cloudflare R2** (`services/r2Backup.ts`, part of the server) | The same backup as one AES-256-GCM file. After every upload it is downloaded, decrypted and checked | Every day between 03:00 and 04:00 in Egypt, once it is set up (1.5). A missed run is made up for, and a failure is retried every hour | The latest 7 daily and the latest 4 weekly (from Sunday's run), as separate files |
| Manual (kept on the owner's computer) | A one-off copy in `/data/backups`, then downloaded and verified | Before risky work | Until the owner removes it |

- Automatic backups start with the first deploy that contains them
  (`AUTO_BACKUPS=false` turns them off). They only read the live data, and only
  ever delete expired folders inside `/data/backups/auto`.
- The copy is safe while the site is in use: it uses SQLite's online backup,
  so it contains every committed change, also in WAL mode.
- Uploaded files never change, so each backup links to them instead of copying
  them. A file deleted from the site takes up space until the last backup that
  holds it expires.
- A backup gets its final name only after it passes its checks. A folder
  starting with `.partial-` is not a backup.
- **Automatic backups are on the same volume as the live data.** They protect
  against mistakes and damaged data, not against losing the volume. The
  off-site copy protects against that.
- **Privacy:** a deleted account's data can remain in automatic and off-site
  backups for about five weeks, or longer if backups stop, because the newest
  7 are always kept. Manual backups do not expire. The published privacy
  policy does not mention backups yet. The wording is the owner's decision.

### 1.1 Check the backups

- **All are recent:** `node ops/monitoring/check-site.mjs full` passes.
  `/api/health` shows `"backup":"ok"` when the newest one is at most 26 hours
  old, `"pending"` during the first hour after a start, and `"late"` after that.
- **Server log:** one line starting `[backup]` after each backup. A failure is
  logged as `[backup] failed:` and `[ALERT] backup:`.
- **Off-site:** `last-run.json` in the destination folder shows `"ok": true`
  with a recent date.

### 1.2 Set up the off-site copy (owner)

On a computer that has this repository, Node.js, and a signed-in Railway CLI:

1. Create `%USERPROFILE%\souq-backups\offsite-config.json`, as described at
   the top of `ops/offsite/pull-backup.mjs`. Never commit it.
2. Run it once: `node ops/offsite/pull-backup.mjs`. It must end with `OK`.
3. Test it: `node ops/offsite/restore-test.mjs <destination>\<backup name>`.
4. Install the daily task:
   `powershell -ExecutionPolicy Bypass -File ops\offsite\install-task.ps1`.
   It runs at 14:00, or as soon as possible afterwards if the computer was
   off, while you are signed in to Windows. A message box appears if it fails.
   `-Remove` removes the task and keeps the copies.

The copies contain personal data. Keep the folder private (BitLocker is
recommended), and do not put it in a shared folder. The script only reads on
the server. To be safe even if this computer is lost, also copy a recent
backup folder to an encrypted drive regularly.

If the computer is often off, the alternative is a separate storage service
such as a Railway bucket. It costs money and needs its own credentials, so it
is the owner's decision.

### 1.3 Test a restore (quarterly, and before risky work)

`node ops/offsite/restore-test.mjs <backup folder>` checks the backup, copies
it to a temporary folder, starts this version of the server on the copy with
every external key blank, and checks that it serves all public listings,
dealers and photos. It never contacts production, only reads the backup, and
deletes the temporary copy. `RESTORE TEST: PASSED` is the only acceptable result.

Test with the version of the code that production runs.

### 1.4 Restore production (owner)

Do this only when the live data is damaged or lost. **Anything saved after the
chosen backup will be lost**, so agree on the backup first.

1. Stop changes and save the current state before replacing anything. If the
   database can still be read, make a manual backup. Otherwise download
   `automarket.db` and any `automarket.db-journal`, `-wal` or `-shm` file.
2. Choose the newest backup from before the damage, and run the restore test
   (1.3) on a downloaded copy.
3. Stop the service: Railway → the service → the latest deployment → **Remove**.
   The volume and its data are kept. The database must not be replaced while
   the server is using it.
4. On the volume, rename the damaged `automarket.db`, and any `-journal`,
   `-wal` or `-shm` file beside it, to names such as
   `automarket.db.damaged-<date>`. **Do not delete them.** A leftover journal
   beside a restored database can damage it.
5. Upload the backup's `automarket.db` as `/data/automarket.db`. Check that its
   size and SHA-256 match `manifest.json`. **Accounts deleted after the backup
   was made come back with it.** If the saved database can be read, a deleted
   account has the same id there, with an address ending in
   `@deleted.invalid`. Make a list of these accounts before the site is public
   again, and delete them again.
6. Put back only the missing uploaded files. Do not overwrite or delete
   existing ones.
7. Deploy the same commit again. Check `/api/health`, then compare the public
   lists with the backup's `manifest.json`. (The manifest also counts hidden
   and inactive records, so its totals can be higher.)
8. Keep the damaged files until the owner agrees they are no longer needed.

Steps 4 to 6 need file access to the volume while the service is stopped
(`railway volume files`). **This procedure has not been tried on production.**
The restore itself has been tested on a separate copy. Practise steps 3 to 7
on a separate test service first. If you cannot do them safely, stop and ask
Railway support before changing anything.

If the volume itself is lost, first ask Railway support whether it can be
recovered. If not, create a volume mounted at `/data` and restore an off-site
copy to it before starting the server.

### 1.5 Encrypted backups in Cloudflare R2 (owner)

These survive the loss of Railway, the volume and the owner's computer.
**They are not running until steps 1 to 6 are done.**

1. Cloudflare → **R2** → create a **private** bucket, such as `asuaq-backups`.
   Do not turn on public access, and do not add lifecycle rules: the server
   removes old backups itself, and only after a new one has been checked.
2. Create two API tokens, **for this bucket only**: one with **Object Read &
   Write** for the server, and one with **Object Read only** for restores. Keep
   the second one out of Railway.
3. Make the encryption key: `npx tsx ops/r2/r2-backups.ts new-key`. Save it in
   a password manager **and** in a second safe place, but not in R2. **Without
   it, nobody can open the backups. If it changes, older backups still need
   the old key.**
4. In Railway, add in one change: `R2_ACCOUNT_ID`, `R2_BUCKET`,
   `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `BACKUP_ENCRYPTION_KEY`.
   This restarts the service. A mistake cannot stop it from starting: the log
   names the wrong setting, and health shows `"offsite":"misconfigured"`.
5. **Check:** within a few minutes the log has an `[r2] daily backup …
   verified` line and an `[r2] weekly backup … verified` line, and
   `/api/health` shows `"offsite":"ok"`.
6. **Prove a restore, with the read-only token.** On a trusted computer with
   this repository, set the five variables for that window only. Then run
   `npx tsx ops/r2/r2-backups.ts list`,
   `npx tsx ops/r2/r2-backups.ts restore latest <new folder>` and
   `node ops/offsite/restore-test.mjs <new folder>`. It must end with
   `RESTORE TEST: PASSED`. Repeat this every 3 months. Delete the folder
   afterwards: it holds personal data and is not encrypted.

**How it stays safe**

- A backup counts only after it has been downloaded again, decrypted, and its
  checksum, database, row counts and uploaded files all match. Only then does
  it get its `.verified.json` file.
- Old backups are removed only after a new one **of the same kind** is
  verified. If a run fails, nothing old is removed. Daily cleanup only works in
  `daily/`, and weekly cleanup only in `weekly/`.
- If it fails, the server logs it, shows it in health, and emails
  `ALERT_EMAIL` (at most every 6 hours). It shows `"late"` after 27 hours.
- One upload can be at most 5 GB, the size of today's volume. During the check,
  the volume needs free space for one more copy of the database and uploads.

## 2. Railway configuration

| Setting | Required value |
| --- | --- |
| Source | GitHub `main`; a push to `main` deploys |
| Build | The `Dockerfile` in the repository root |
| Start command | None (the Dockerfile sets it) |
| Volume | The existing one, mounted at `/data`. Never create, detach, replace or wipe it |
| Database, uploads | `/data/automarket.db`, `/data/uploads` (set by the Dockerfile) |
| Health check | `/api/health`, 120 seconds |
| Restart policy | On failure, at least 5 retries (10 today) |
| Replicas | **1.** A volume-backed service cannot run several, and SQLite needs a single server writing to it |
| Sleep when idle | Off |

**`railway.json` is being retired.** Railway's documentation gives
**1 January 2027** as the last day it is read; its command-line tool still says
1 December 2026. If the file stops being read, the saved service settings
apply. As checked on 30 November 2026:

- The saved builder is *Railpack*, but Railway's documentation says a
  `Dockerfile` in the root is detected automatically.
- The health check path, restart policy (on failure, 10 retries), single
  replica and volume are also in the saved settings. The health check timeout
  would be Railway's default of 300 seconds.
- If the wrong builder were ever used, the server would refuse to start rather
  than run without production mode, or with its data outside the volume.

So losing the file should not break the next deploy. To remove the remaining
doubt, do this **(owner)** before the next deploy: Railway → the service →
**Settings** → set the builder to **Dockerfile** (path `Dockerfile`) and the
health check timeout to **120** seconds. Review the changes before applying
them. Confirm that nothing about the **volume** changes. Applying them may
redeploy the service, which causes a short interruption.

**Never run `railway config migrate`, `config apply` or `cutover` for this
service.** A trial of `migrate` dropped the restart policy and left out the
volume.

Deploys cause a short interruption, because Railway never runs two versions on
one volume at the same time. Railway checks `/api/health` only during a deploy.
After that, section 6 applies.

### Environment variables

Set them in Railway → the service → **Variables**. Changing one redeploys the
service.

| Required | Optional |
| --- | --- |
| `JWT_SECRET`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` | `BREVO_SENDER_NAME`, `GEMINI_API_KEY`, `ALERT_EMAIL`, `AUTO_BACKUPS`, the five R2 settings (1.5), `AI_RATE_LIMIT_PER_MINUTE`, `AI_RATE_LIMIT_PER_HOUR`, `CLIENT_IP_HEADER`, `UPLOAD_QUOTA_MB_PER_DEALER`, `UPLOAD_MIN_FREE_MB`, `CORS_ORIGINS` |

- Leave `RECAPTCHA_SECRET` **unset**: the app has no captcha, so app users
  could not sign in (section 8).
- Never set `ALLOW_EPHEMERAL_STORAGE`, `SEED_DEMO_DATA` or
  `AUTH_RATE_LIMIT_MAX` in production.
- For `ADMIN_*`, see section 5.
- A new `JWT_SECRET` signs everyone out.

## 3. Incidents and recovery

| What you see | What to do |
| --- | --- |
| Site down | Railway → the service → **Deployments** and **Logs**. If the server crashed and did not restart, restart the latest deployment. If a deploy caused it, use the next row |
| A deploy failed or broke something | Railway → **Deployments** → the last good one → **Redeploy** or **Rollback**. Data stays on the volume. First check that the older version works with any database change since then (Phase 2 makes none), **and with today's settings: versions before Phase 2, such as `1ae1d95`, do not start when `ADMIN_EMAIL` is set without `ADMIN_PASSWORD`. If the password was already removed, remove `ADMIN_EMAIL` (and `ADMIN_PASSWORD_FORCE_RESET`) too before going back.** The administrator account stays |
| The server will not start | Read the first lines of the log. `Invalid configuration` lists each wrong setting. If it says no volume is attached or the database is empty, **stop: do not seed, reset or recreate anything**, and check the volume |
| `/api/health` answers 503 | The database cannot be read. Follow 1.4. Do not restart repeatedly |
| `"storage":"low"` | Free space is below twice `UPLOAD_MIN_FREE_MB` (1 GB by default); uploads pause below 512 MB. Find out what is growing. 5 GB is the largest volume on the current plan, so more space needs a plan change. **Never delete live data or uploads** |
| `"backup":"late"` | Read the `[backup] failed:` lines in the log, and fix the cause. It retries every hour. Make a manual backup in the meantime |
| `"offsite":"late"` or `"misconfigured"` | Read the `[r2] failed:` or `[config] WARNING:` line in the log, and fix the cause. It is tried again every hour, and existing backups are kept |
| `"email":"failing"` | Three or more code emails in a row failed. Check Brevo (API key, sender, daily limit) and the log. It clears after the next email is sent successfully, or after a restart |
| `[ALERT] server-errors` | At least 10 requests failed within 5 minutes. Check the log just before the alert, and any recent deploy |
| Data is wrong or missing | Stop, and note the time. Do not restore yet. Make a manual backup first, then use 1.4 |
| A secret leaked | Replace it where it was issued, update Railway, then cancel the old one. For `JWT_SECRET`, see above |
| Slow site | Compare the listing count, CPU use and response times with the tested limits (section 7) |

After an incident, write down what happened, when, what was affected and what
changed. Tell the people affected if data was lost or exposed, and check
whether the law requires a formal notice.

## 4. Email

Verification codes are sent through Brevo's API. A code is stored only as a
bcrypt hash, expires after 10 minutes and allows 5 attempts. The sending
limits are 5 an hour per address and per network, and one a minute per
address. If Brevo refuses an email or cannot be reached, the user sees an
error instead of "sent". The API key is never logged. "Accepted" by Brevo does
not mean "delivered": only a real inbox proves delivery.

**Status on 30 November 2026:** emails are sent from a Gmail address under the
old name "Souq Cars". The domain has no SPF, DKIM, DMARC or MX records, so
messages may be marked as spam.

Follow this order **(owner)**. If the sender is changed before Brevo accepts
the new one, verification emails will fail.

1. Brevo → **Senders, domains & dedicated IPs** → **Domains** → add `souq-elsyrat.com`.
2. Add the DNS records **exactly as Brevo shows them** where the domain's DNS
   is managed. The current name servers are `ns1.dns-parking.com` and
   `ns2.dns-parking.com`. **Keep the existing `google-site-verification` TXT
   record.** The domain has no SPF record today. If that changes, keep one
   single SPF record and combine the values in it. Two SPF records make SPF
   fail. Add DMARC as Brevo suggests; start with `p=none`.
3. In Brevo, select **Authenticate** and wait until every record is verified.
4. Brevo → **Senders** → add `Asuaq Cars <no-reply@souq-elsyrat.com>`.
5. In Railway, set `BREVO_SENDER_EMAIL=no-reply@souq-elsyrat.com` and
   `BREVO_SENDER_NAME=Asuaq Cars`. This redeploys the service.
6. Test with a real inbox. Run a **separate local copy** with its own empty
   database and the real Brevo settings, and register with an address you own.
   In Gmail, **Show original** must say `PASS` for SPF, DKIM and DMARC. Enter
   the code on the registration screen. Then check password reset, the Arabic
   and English text, and the spam folder. Do not put the key in a file that Git
   tracks, and do not create a production account just to test.

Replies to a `no-reply` address are not read. To receive them, set up a
separate mailbox (this needs MX records).

## 5. Administrator access

Every administrator must use an address the owner controls. Administrators
cannot reset their password by email, so an email address alone never gives
anyone access.

**What to know first**

- **The address must not belong to any existing account.** An existing account
  is never made an administrator. The address first proposed is already in
  use, so it cannot be used without changing an existing record. Adding
  `+admin` to a Gmail address gives the same account as without it.
- An address such as `admin@souq-elsyrat.com` works. It does not need a
  mailbox, because administrators do not receive sign-in emails.
- **Deploy Phase 2 before changing these settings.** Earlier versions do not
  start when `ADMIN_EMAIL` is set without `ADMIN_PASSWORD`, and can create a
  Gmail administrator that nobody can sign in as (with dots or `+`).
- If you must remove the password before that deploy, remove **all three**
  `ADMIN_*` variables together.

**Change the current administrator's address (recommended; needs approval
because it changes one production record).** The account keeps its id,
password, permissions and history. **Keep this order.** If the old settings
stay in Railway, the next restart creates a **second** administrator.

1. Make and verify a backup. Check that the current administrator can sign in.
2. In Railway, **in one change**, remove `ADMIN_PASSWORD`,
   `ADMIN_PASSWORD_FORCE_RESET` **and** `ADMIN_EMAIL`. After the restart, check
   that the administrator can still sign in.
3. Check only. This changes nothing, and shows no address. It must say
   `CHECKED: it is safe`:
   `railway ssh --project <id> --environment <id> --service <id> "cd /app && NEW_ADMIN_EMAIL=<address> npx tsx services/changeAdminEmail.ts"`
4. Run the same command with `--apply` at the end. It must say `CHANGED`. If
   it says `NOT CHANGED`, **stop**: the reason is shown, and nothing was
   changed.
5. Sign in at `/admin` with the new address and the **same** password. Check
   each section, without changing any records. The old address must no longer
   work.
6. Leave all three `ADMIN_*` settings empty, except for recovery (below).

To go back, run step 4 with the old address. Do not add the old settings again.
**Before going back to a version older than Phase 2, read section 3.**

**Recovery:** if the administrator's password is lost, set `ADMIN_EMAIL`, a
**new** `ADMIN_PASSWORD` and `ADMIN_PASSWORD_FORCE_RESET=true`, and deploy
once. Sign in, change the password on the website, then remove
`ADMIN_PASSWORD_FORCE_RESET` and `ADMIN_PASSWORD`. Each password value is
applied only once, so a forgotten setting does not reset it at every start.

Leave `ADMIN_PASSWORD_FORCE_RESET` unset except during recovery. If it was
left set, remove it as in step 2.

## 6. Monitoring and alerts

`GET /api/health` shows words only, never numbers, paths or error details:

`{"status":"ok","uptime":123,"checks":{"database":"ok","storage":"ok","backup":"ok","email":"ok"}}`

| `status` | HTTP | Meaning |
| --- | --- | --- |
| `ok` | 200 | Everything is fine |
| `degraded` | 200 | The site works, but storage, backups or email needs attention |
| `unavailable` | 503 | The database cannot be read |

Only a database failure returns 503, so a late backup or low storage can never
cause a failed deploy or take the site down.

| Problem | What notices it | How the owner is told |
| --- | --- | --- |
| Site, database, home page or listings not working | GitHub monitor, every 30 minutes (3 tries). **By 1 December it had not run once**, 5 hours after it was added. Use an uptime service as well | GitHub email |
| Late backup, low storage, failing email, certificate with under 14 days left | GitHub monitor, daily at 06:15 UTC | GitHub email |
| Failed backup, low storage (checked hourly), repeated server errors | The server | Log, plus an email if `ALERT_EMAIL` is set. At most one email per kind every 6 hours |
| Failing code emails | The server | Log and health. It cannot be reported by email |
| Failed deploy or crash | Railway, once the owner sets up notifications | As the owner chooses |
| Failed off-site copy | The scheduled task, once installed | Message box on that computer |

Crashes followed by a quick restart may be missed by the GitHub monitor.

**GitHub monitor** (`.github/workflows/site-monitor.yml`): it starts working
once it is on `main`, and needs no account, password or secret. GitHub usually
emails the person who last changed the schedule.

Set up and test **(owner)**:

1. GitHub → **Settings** → **Notifications** → **Actions**: turn on email for
   failed workflows.
2. Test the alert: repository → **Actions** → **Site monitor** → **Run
   workflow** → mode `up`, site `https://souq-elsyrat.com.invalid`. The run
   must fail, and an email must arrive. A run you start yourself notifies you;
   scheduled runs notify whoever last changed the schedule, so make sure that
   is also you. Then run `full` on the real address; it must pass.
3. GitHub may start scheduled runs late, and stops them after 60 days without
   activity in a public repository. **Also use a dedicated uptime service**
   (for example UptimeRobot or Better Stack): check `/api/health` every 1 to 5
   minutes and alert unless the answer contains `"status":"ok"`. Test its
   alert too.
4. Railway → **Workspace settings** → **Notifications**: add rules for failed
   deploys and crashes. There are none today. Test one if Railway allows it.
5. Set `ALERT_EMAIL` in Railway to **one** address you read. Do this after
   section 4 so the alerts come from the new sender. The server still starts if
   the address is mistyped: the log says `[config] WARNING: ALERT_EMAIL`, and
   alerts are only logged.
6. Send a real test alert from the running service. It uses the server's own
   settings, and does not open the database or print any setting:
   `railway ssh --project <id> --environment <id> --service <id> "cd /app && npx tsx services/testAlert.ts"`
   `SENT` means that Brevo accepted the email. **Alerts work only once it
   arrives**, so check the inbox and the spam folder. `NOT SENT` gives the reason.

## 7. Capacity

See the capacity section of the
[Phase 2 report](PHASE-2-PRODUCTION-INFRASTRUCTURE-REPORT.md) for measured
limits. They come from a developer laptop, not Railway, and are not
guarantees.

- The server uses one CPU core, and slow requests delay all others.
- The main limit is the **number of listings**: `/api/cars` returns all of
  them at once. Load listings in pages (a website and app change) before the
  catalogue grows to about 500.
- Do not add replicas, or move to another database, as a quick fix.
- Watch CPU, memory, response times, errors, listing count and free space in
  Railway → **Metrics** and **Logs**.
- **Never run load tests against production.**

## 8. Security notes

- **Visitor addresses:** every sign-in, code and AI limit is counted per visitor
  address. On Railway it comes from `X-Real-IP`
  (`services/clientAddress.ts`), because Express sees one of Railway's own
  machines instead. **Check after the first deploy that has this,** with empty
  sign-in requests (`POST /api/auth/login` with the body `{}`; nothing is
  looked up):
  1. Send 4 requests, each on a **new** connection. `RateLimit-Remaining` must
     go down by one each time: 4, 3, 2, 1.
  2. Send one with a made-up `X-Real-IP`. It must continue to 0. **If it goes
     back to 4, people can fake their address:** set `CLIENT_IP_HEADER=none`
     in Railway, and report it. Visitors then share limits again.
- **Shared mobile networks:** one address can stand for many people. The limits
  are 5 sign-in requests a minute and 5 codes an hour per address. If real
  people see "Too many requests", consider limits per account as well.
- **AI search** allows 10 requests a minute and 60 an hour per visitor, and 2 at
  once. Messages can be up to 500 characters, and their text is not logged.
  **Also set a spending limit for the Gemini key in Google Cloud.**
- **Bot protection:** auth routes allow 5 requests a minute per address, and
  code emails are limited (section 4). Anyone with many addresses can still
  register unverified accounts. A real fix needs a check that the app supports
  too (for example Play Integrity together with reCAPTCHA), so it is a
  separate project.
- **Uploads:** only image and video types confirmed from the file's contents
  are accepted: photos up to 5 MB, videos up to 100 MB, up to 500 MB per
  dealer by default. Uploaded but unused files are removed after 48 hours
  (only files recorded since that feature was added).
- **This repository is public.** Consider making it private (GitHub →
  **Settings** → **General** → **Danger Zone**). Check first that Railway still
  has access, and that the GitHub plan covers the monitor's run time, because
  private repositories have a monthly limit.
- Run `npm audit --omit=dev` before each release.

## 9. Staging (not set up; owner decision)

Use a separate Railway environment with **its own volume** and secrets, demo
data only, and no production data. Deploy from its own branch. Build test apps
with `--dart-define=API_BASE_URL=https://<staging address>`. It also lets you
practise section 1.4 safely.
