# Phase 2: Production infrastructure report

Asuaq Cars, 1 December 2026. This is the detailed technical report. A shorter summary is in `ASUAQ_CARS_PHASE_2_FINAL_EXECUTION_REPORT.pdf`.
Production still runs the Phase 1 commit `1ae1d95`. **Phase 2 has not been
committed, pushed or deployed. It needs the owner's approval.** This repository
is public, so this report leaves out secrets, internal IDs, email addresses and
account details.

## 1. Executive summary

**Status: COMPLETE WITH BLOCKERS** (section 2).

- **The proposed code is tested and ready for a deployment decision.** All the
  safe work that did not need the owner is finished, except the last 3 minutes
  of the load test.
- **A serious bug was found in the version proposed earlier, and fixed.** In
  that version, setting `ALERT_EMAIL` to any address containing the letter "s",
  including any at `souq-elsyrat.com`, **would have stopped the server from
  starting**. It was never live. A mistyped alert address now only causes a
  warning in the log.
- **A rollback risk was found and added to the runbook.** After
  `ADMIN_PASSWORD` is removed, the version now live (`1ae1d95`) will not start
  unless `ADMIN_EMAIL` is removed too.
- **Backups:** the production backup of 30 November still matches its copy on
  the owner's computer. It was restored again with the final code, on a
  separate copy. Daily backups are ready but **not live**.
- **Tests on the exact code:** 240 of 240 tests and 23 of 23 integration checks
  passed. Its answers also match the live version's.
- **Load test:** **stopped at the owner's request after 27 of 30 minutes.** With 100
  users and 1,000 listings, the recorded 27 minutes had **102,695 requests and
  no errors**. The average was 29 ms, and 95% finished within 81 ms. **This is
  strong evidence, but not a completed 30-minute pass.**
- **Existing production data was not changed.** The database file has not been
  written to since 28 November.
- **Waiting for the owner:** approval to deploy, email and DNS access, an
  administrator address, alert setup, and the other decisions in section 15.
- **The circular logo is prepared only as the external Android app icon**
  (section 10). An earlier version of this report said it was also used in the
  website and app. That was a misunderstanding and has been undone. **The
  website files and app screens are identical to the live version.**

**Changes since the earlier report**

| Change | Why |
| --- | --- |
| `ALERT_EMAIL` accepts every valid address, and a mistyped one cannot stop the server | Fixes the serious bug above |
| New command: `services/testAlert.ts` | Sends a real test alert. There was no way to prove that alerts arrive |
| Server backups: the newest 7, plus the newest from each of the **previous** 4 weeks | Before, the current week counted as one of the 4, so only 3 earlier weeks were kept |
| Only one off-site copy can run at a time | Two copies running together could interfere with each other. If a run is cut off, its lock expires after 3 hours |
| Verification emails in Arabic and English, with plain text and a 15-second limit | Required for Phase 2. This was earlier uncommitted work, so **the owner must approve including it** |
| Runbook: the rollback warning, and a restore step for accounts deleted after a backup | Both were missing |
| The approved logo as the Android app icon only | The owner clarified how it should be used |
| Proposed privacy wording, as a separate local draft | Needs the owner's review. It is **not** in the proposed commit |

## 2. Final status and closure decision

**COMPLETE WITH BLOCKERS.** Phase 2 cannot be marked COMPLETE until the items
below that say **not met** are done, or the owner accepts them in writing where
the closure criteria allow that.

| Closure requirement | Result |
| --- | --- |
| Production backup verified | **Met** |
| Restore test succeeds | **Met**, with the final code |
| Automatic backup deployed and verified | **Not met:** tested locally, needs the deploy |
| Off-site backup process working, or accepted as an exception | **Not met:** the tool is tested, but needs the deploy and the owner's setup. One verified manual copy is off-site |
| Railway configuration verified | **Met.** Two changes are recommended |
| Email delivery proven, or the limitation accepted | **Not met (owner)** |
| Administrator access secure and verified | **Not met (owner)** |
| High-severity findings fixed in production | **Not met:** fixed in the code, needs the deploy |
| Monitoring and alert delivery working, or accepted as an exception | **Not met:** needs the deploy and the owner's setup |
| Capacity limits documented and accepted | **Documented, not yet accepted by the owner.** The 30-minute target is **unverified:** 27 minutes were recorded (section 9) |
| Logo added if supplied, or the missing file documented | **Met:** prepared as the Android app icon only, but not released (section 10) |
| Required regression tests pass | **Met** |
| Production data intact | **Met** |
| Documentation complete | **Met** for this stage. It must be updated after the deploy |
| Owner receives the report and PDF | **Met** with this report |

**Status of each part**

| Part | Implemented | Tested locally | Approved | Deployed | Verified in production | Blocked by owner |
| --- | --- | --- | --- | --- | --- | --- |
| Manual backup | Yes | Yes | Yes | Not needed | **Yes** | No |
| Automatic backups | Yes | Yes | No | No | No | Deploy approval |
| Off-site copy of automatic backups | Yes | Yes | No | No | No | Deploy, then setup |
| Railway: Dockerfile and 120 seconds | Prepared | Not applicable | No | No | No | Approval |
| Security and speed fixes | Yes | Yes | No | No | No | Deploy approval |
| Arabic and English emails | Yes | Yes | No | No | No | Approval to include, and to deploy |
| Email domain and real delivery | Steps only | Not possible | No | No | No | Brevo, DNS, inbox |
| New administrator | Steps only | Yes, on test data | No | No | No | Address, approval |
| Health details and server alerts | Yes | Yes | No | No | No | Deploy, alert address |
| GitHub monitor and its email | Yes | Script only | No | No | No | Deploy, GitHub settings |
| Railway alerts | Steps only | Not possible | No | No | No | Approval, settings |
| Android app icon | Yes | Yes | Design: yes | No | No | No: next app release (Phase 3) |
| Privacy wording | Draft | Not applicable | No | No | No | Review |

## 3. Backup and recovery evidence

**Production backup, checked again on 1 December 2026 (read-only)**

| Check | Result |
| --- | --- |
| Backup time | 30 November 2026, 16:09:30 UTC |
| Database copy | 229,376 bytes. SHA-256 `f9a65b0edc5fb579e4cea6da37ce51285905b91cc128e4fd6f89ff9b697d2fda` |
| Manifest | 2,551 bytes. SHA-256 `3bc44e5228ad7571f24d51dd8ce85f853174928562f011b89cdfc0a23f7b466d` |
| Off-site copy | On the owner's computer. **Both checksums match the files on the server** |
| Checks when it was made | SQLite integrity check `ok`; the structure and row counts of all 32 tables matched; the downloaded copy passed 11 of 11 checks |
| Is it still current? | **Yes.** The live database was last written on 28 November at 11:18:01 UTC, so it has not changed since the backup. The two files have different checksums because SQLite writes a new file when it makes a backup |
| Uploaded files | None in production. No record refers to an uploaded file |
| Other backups on the server | The backup from 17 October and its manifest. Nothing was deleted |

**Restore test with the final code, on 1 December.** A separate copy of the
backup was used. The new backup code backed it up (32 tables, integrity `ok`).
The new restore test then passed every check. The server started and served
**10 of 10** public cars and **4 of 4** dealers. The temporary copies were
deleted, and nothing was restored to production. There are no photos in
production, so restoring photos was tested only with sample files.

**Automatic backups (ready, not live)**

| Requirement | How it works, and how it was tested |
| --- | --- |
| Daily database and uploads backup | About every 24 hours. The first runs one minute after a start if no recent backup exists. In a local production-mode test, the first was ready after about 60 seconds, with integrity `ok` and 32 tables |
| Checks | Integrity check, SHA-256 of the database, row counts for every table, and the number and total size of uploaded files |
| Safe names | A backup is built in a `.partial-` folder and gets its final name only after its database passes its integrity check |
| Interrupted or failed backups | Never counted as finished. The next backup removes the leftovers. A failure is logged, sent as an alert (if alert email is set up) and retried every hour |
| Overlapping backups | A second run is refused, on the server and now also in the off-site tool |
| Low storage | It stops if the copy would leave too little free space. Low storage also triggers an alert |
| Kept on the server | The newest 7, plus the newest from each of the previous 4 weeks. **Manual backups are never deleted automatically** |
| Off-site copy | Downloads the newest backup, plus only the uploaded files not already copied. It checks them before giving the copy its final name, never overwrites an older copy, and reports failures. Kept for 35 days, and always at least the newest 7. A test run with production on 30 November correctly reported that there was no automatic backup yet |

**Is the retention rule safe and consistent?** Yes. The oldest server backup is
normally about 29 days old and the oldest off-site copy about 35 days, so
deleted data normally leaves both within about 5 weeks. It can stay longer if
backups or copies stop, because the newest ones are kept. Manual backups have
no time limit. This needs the owner's decision (section 11).

The off-site task is ready but **not installed**. Setup, locations, checks,
restoring and failed backups are covered in section 16.

## 4. Railway configuration before and after

Checked again on 1 December, read-only. The service with the custom domain
`souq-elsyrat.com` is running commit `1ae1d95` from `main`. **No setting was
changed, so "after" shows the proposed values.**

| Setting | Before (saved setting / live deployment) | After (proposed, needs approval) |
| --- | --- | --- |
| Builder | Railpack / Dockerfile (`railway.json` selects it) | **Dockerfile** |
| Dockerfile path | Empty / `/Dockerfile` | **`Dockerfile`** |
| Start command | Empty (the Dockerfile runs `npx tsx server.ts`) | No change |
| Health check path | `/api/health` | No change |
| Health check timeout | Empty / empty, although `railway.json` asks for 120 (Railway's default is 300) | **120 seconds** |
| Restart policy | On failure, 10 retries (`railway.json` asks for 5) | No change: keep 10 |
| Replicas | Live deployment: 1 | No change: keep 1 |
| Sleep when idle | Off | No change |
| Volume | 5,000 MB, ready, mounted at `/data`. The container reports 4,597 of 4,614 MB free | **Never change** |
| Database and uploads | `/data/automarket.db` and `/data/uploads`, both on the volume | **Never change** |

- **The Dockerfile in the proposed version is suitable for production.** It
  installs the exact package versions, builds the website, sets production mode
  and the `/data` paths, and starts one server. The server refuses to start on
  Railway without the volume, or with an unexpectedly empty database. The local
  check triggered the empty-database protection, and it worked.
- **The latest log lines had no errors**, and the live service was healthy.
  Railway also has no alerts set up (section 8).
- **`railway.json` deadline:** Railway's documentation says 1 January 2027; its
  command-line tool says 1 December 2026. The service should keep working
  either way. Setting the builder first removes the remaining doubt.
- **`railway config migrate` was not run. Never run it.** An earlier trial
  removed the restart policy and left out the volume.

## 5. Email and DNS status

| Check | Result |
| --- | --- |
| Brevo API key | **Valid.** On 1 December, Brevo answered HTTP 200 to a read-only request from the live service. The key was not shown |
| Sender | Still a Gmail address under the old name "Souq Cars". **Not changed** |
| SPF, DKIM, DMARC and MX | None on 30 November (checked with two DNS services). **No records were invented** |
| Google verification record | Must be kept |
| Arabic and English | **Ready:** both languages are in the message, with a plain-text version (tested) |
| Registration and password reset | Codes, reset, expiry, the limit on wrong codes, and sending limits pass the automated tests. Both use the same email |
| Failed sending | The user sees an error, not "sent". If Brevo does not answer within 15 seconds, sending fails instead of waiting. Three failures in a row appear in the log and in health |
| API key in logs | Tests check that it is not logged |
| **Real delivery** | **Not tested. Email cannot be described as working yet** |

**Needed from the owner:** access to Brevo and to the domain's DNS settings,
and a real inbox for testing. The Brevo account's domain settings were not
read, because that needs separate permission. Follow runbook §4 **in order**,
and copy the DNS records exactly as Brevo shows them. Changing the sender
before Brevo accepts it would stop verification emails.

## 6. Administrator security

| Check | Result |
| --- | --- |
| Starting without `ADMIN_PASSWORD` | Checked with both versions' settings code. `1ae1d95` **refuses** to start with `ADMIN_EMAIL` alone; the proposed version accepts it |
| New administrator, on an empty test database | `admin@souq-elsyrat.com` was created and could sign in, **also after `ADMIN_PASSWORD` was removed**. An administrator page worked after signing in, and returned 401 without it |
| Rollback | **New warning:** after removing the password, also remove `ADMIN_EMAIL` and `ADMIN_PASSWORD_FORCE_RESET` before going back to `1ae1d95`. The administrator account stays |
| Administrator address | **The address first proposed belongs to another account, which was not changed.** The owner must choose a new one. It will be checked against existing accounts before it is used |
| Current administrator's sign-in | **Not tested.** It needs the owner's password, which the owner must enter. Check it before any change. The account was not changed |
| Passwords and sessions | Passwords are hashed with bcrypt. Sessions last up to 7 days and end after a password change. Sign-in attempts are limited. Automated tests pass |
| Administrator permissions | Tests confirm that administrators cannot be deleted in the app, nobody can register as one, and password reset emails do not work for them |

The steps for creating the new administrator are in runbook §5. They add one
production account, so they need separate approval.

## 7. Security audit

| Level | Finding | Status |
| --- | --- | --- |
| Critical | None found | - |
| High | `ALERT_EMAIL` could stop the server (only in the earlier Phase 2 version, never live) | **Fixed and tested** |
| High | Removing `ADMIN_PASSWORD` would stop the version now live | **Fixed in the proposed version, not live.** The runbook has a rollback warning |
| High | No automatic backups, and the daily off-site copy is not set up | **Built and tested, not live.** A manual off-site copy is verified |
| High | The site slowed down as people saved favourites | **Fixed, not live** |
| Medium | Slow search, dropped idle connections, few health checks, and an administrator sign-in problem | **Fixed, not live** |
| Medium | Email domain not authenticated; privacy policy does not mention backups; public repository | **Owner** |
| Medium | No bot check at registration. Someone using many network addresses could create unverified accounts | Accepted for now. It needs a solution that also works in the app |
| Moderate | One issue in the `qs` package that Express uses. On 1 December, `npm audit` said a fix is available, but a preview did not show what it would change. **It was not applied.** The server does not use that version to read addresses, forms or JSON | Accepted for now. Update and test the package separately |
| Low | The container runs as root; some missing pages return the home page with code 200, but no private files | Accepted for now |

| Protection | Evidence |
| --- | --- |
| Administrator pages need sign-in | 5 administrator routes returned 401 on the live site (30 November), and one did in the new local test. Automated tests cover the rest |
| Dealers cannot edit or delete each other's listings | An automated test and an integration check |
| Private files stay private | Live checks on 30 November, and tests for upload folders and unknown upload addresses |
| Uploads | Automated tests for file types, file contents, who may upload, storage limits and interrupted uploads |
| Codes, sessions and rate limits | Automated tests and integration checks |
| HTTPS, CSP, HSTS, other security headers and CORS | Checked on the live site on 30 November |
| Secrets | None of the patterns checked were found in the live website's main code file. No secrets or private details were found in the proposed text files; the only 2 matches are made-up test addresses. `.claude/settings.local.json` was already in Git, has no secrets of the types checked, and is not changed by this proposal |
| Database queries | The changed queries do not insert user input, and no change alters the database structure |

**This was not an external penetration test.** The high-severity findings that
affect production remain there until Phase 2 is deployed and, for off-site
copies, set up.

## 8. Monitoring and alert delivery

| Check | How | Status |
| --- | --- | --- |
| Website, server, database and listings | GitHub, about every 15 minutes, with 3 tries | The script **passed on the live site on 1 December**. With an unreachable address it failed with code 1 and GitHub's error format. Tests cover short failures and retries. **The schedule and GitHub email are not live** |
| Late backup, low storage, failing email, and a certificate with under 14 days left | GitHub, daily | Tests cover late backups and health warnings. The check for an expiring certificate has not been tested with such a certificate. **Not live** |
| Database, storage, backup and email | `/api/health` | **Not live** (the live version checks only the database). Tested locally; only a database failure returns 503 |
| Failed backup, low storage and repeated errors | Server log, and email if `ALERT_EMAIL` is set (at most once every 6 hours for each kind) | Tested locally. **No alert email has been delivered** |
| Real test alert | `npx tsx services/testAlert.ts`, run in the live service (runbook §6) | **New, tested locally.** It reports success only if Brevo accepts the email. The owner must still confirm it arrived |
| Failed deploys and crashes | Railway notifications | **Not set up (owner)** |
| Failed off-site copy | Message box on the owner's computer | The error code was tested. **The box was not shown, and the task is not installed** |

**No alerts are working yet.** After the deploy, the owner must turn on GitHub
email, then run the workflow with a wrong address to send a real failure email.
GitHub can delay scheduled checks, and stops them after 60 days without activity
in a public repository. A separate uptime service is therefore recommended.
Use only an address the owner approves.

## 9. Load test measurements

**Setup:** a separate local server in production mode, with 1,000 accounts, 100
dealers and 1,000 listings, unless stated otherwise. All data was fake. Rate
limits stayed on, and each simulated user had a separate network address. Users
arrived over 20 seconds, then waited 1 to 3 seconds between actions: browsing,
searching, viewing listings, reels and dealers, signing in, saving favourites,
uploading photos, and adding and editing listings. **Production was never load-tested.**

**These are laptop results** (Intel i7-11800H, 16 GB, Node 24), **not a
promise for Railway.** Network delay, Railway's CPU and disk, and large numbers
of photos and videos were not tested.

**Main test: 100 users and 1,000 listings. Stopped after 27 of 30 minutes at
the owner's request.** It started on 1 December at 15:19:15 UTC, on the exact
server code of `576c3bf`. The proposed server code is identical. Results were
saved every minute, and the server was measured every 5 seconds. **The
30-minute target is not verified.**

| Measurement | Result over the saved 27 minutes |
| --- | --- |
| Requests | 102,695 (63.4 per second) |
| Errors | **0 (0%)**, and no requests were rate-limited |
| Response time | Average 29.1 ms; P50 21.6; P95 81.2; P99 150.8; slowest 1,197 ms |
| CPU (one core) | Average 51.7%, highest 84.7% |
| Memory | Average 283 MB, highest 362 MB, with no steady rise |
| Recording | 327 samples over 27.2 minutes. The longest gap was 5.1 seconds, so the computer did not sleep |
| Backup during the test | One automatic backup, with integrity `ok` |
| Database | No requests failed. After the test was stopped suddenly, the integrity check was `ok`, with no foreign key problems, 1,010 listings and 6,013 favourites. Database time was not measured separately, and the final check of the server log did not run |

**The laptop was unplugged after 19 minutes** (15:38:26 UTC, Windows log).
Responses slowed in that same minute. There was no gradual slowdown before it.
Unplugging is the most likely cause, but the test cannot prove it, because the
data also kept growing and light document work was running on the laptop.

| Part of the test | Requests | Errors | Average | P95 in each minute | Average CPU |
| --- | --- | --- | --- | --- | --- |
| Plugged in: first 19 minutes | 72,435 | 0 | 22.5 ms | 44 to 83 ms | 48% |
| On battery: next 8 minutes | 30,250 | 0 | 45.1 ms | 82 to 173 ms | 61% |

The table covers 27 full minutes. The other 10 requests came just after them.

| Action | Requests | Average | P50 | P95 | P99 | Errors |
| --- | --- | --- | --- | --- | --- | --- |
| Home page listings | 23,715 | 40.3 ms | 32.6 | 89.1 | 151.1 | 0 |
| Top dealers | 23,714 | 21.9 ms | 15.7 | 71.7 | 128.7 | 0 |
| Listing details | 19,654 | 23 ms | 12.9 | 68.5 | 130.2 | 0 |
| Search | 11,725 | 36.8 ms | 29 | 84.9 | 153.8 | 0 |
| Dealer profile | 7,852 | 18 ms | 8.3 | 62.3 | 116.8 | 0 |
| Save a favourite | 6,371 | 29.2 ms | 19.1 | 75.4 | 145.6 | 0 |
| Website page | 3,950 | 44.4 ms | 20.2 | 172.2 | 370.2 | 0 |
| Reels | 3,191 | 18.9 ms | 8.4 | 64.9 | 131 | 0 |
| Health check | 1,535 | 17.2 ms | 7.4 | 64.5 | 120.1 | 0 |
| Sign in | 100 | 86.7 ms | 71 | 155.2 | 202.8 | 0 |
| Photo upload (250 KB) | 444 | 64 ms | 32.2 | 211 | 505.3 | 0 |
| Edit a listing | 434 | 17.7 ms | 13.4 | 39.2 | 79.9 | 0 |
| Add a listing | 10 | 12.7 ms | 10.5 | 27.1 | 27.1 | 0 |

P50, P95 and P99 are in milliseconds.

**Other results**

| Test | Requests/s | Average | P50 | P95 | P99 | Errors | Average CPU, peak memory |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 200 users, 1,000 listings, 2 min, before the fixes | 55.5 | 1,637 ms | 1,527 | 2,608 | 6,207 | 19 (0.27%) | 94%, 296 MB |
| 200 users, 1,000 listings, 5 min, with the speed fixes | 84.1 | 724 ms | 555 | 1,748 | 3,589 | 0 of 25,571 | 92%, 310 MB |
| 200 users, 200 listings, 2 min, before the favourites fix | 115.1 | 21 ms | 12 | 76 | 151 | 0 | 48%, 210 MB |

These three tests were run on 30 November and 1 December and used the working
folder at the time, not the exact final code.

**Results did not change.** The live version and the exact proposed version
gave the same results in **all 40** comparisons of server responses and **all
1,706** search comparisons, using the same random test data for both versions.

| Fix | Before | After |
| --- | --- | --- |
| Favourites counted once (listings query with 1,585 favourites) | 59.5 ms | 5.7 ms |
| Search text remembered | 34 to 58 ms | 2 to 3 ms |
| Idle connections kept open for 75 seconds instead of 5 | 21 connection errors in a 200-user test | 0 |

**Earlier attempts are not counted:** one was stopped
after 9 minutes and revealed the favourites problem, one was interrupted when
the computer slept, and one was stopped at the owner's request after 26.2
minutes. Another was stopped after a few minutes, when the `ALERT_EMAIL` bug was
found, so the test could use the fixed code.

**Guidance for launch**

- **Start with up to about 100 users at the same time, and about 200 listings,**
  and watch how the live site copes. The laptop handled 100 users with 1,000
  listings for 27 minutes without errors, but Railway may be slower.
- **With 1,000 listings, 200 active users is too many.** In the 5-minute test,
  the average was 724 ms, and the server was close to its limit.
- **Plan to load listings in pages before there are about 500.** `/api/cars`
  sends every listing at once, and this is the main limit that remains. Paging
  needs changes in both the website and app. The 500 figure is a cautious
  estimate, not a test result.
- **Do not add replicas.** The single volume and SQLite need one server.
- **Watch:** CPU above 70% for more than 5 minutes, P95 above 1 second, errors,
  memory, free storage, and the number of listings.

## 10. App icon and branding status

**The owner's circular logo is only the external Android app icon.** It is ready
locally but has not been released. Full evidence and screenshots are in
`ASUAQ_CARS_LOGO_CORRECTION_REPORT.pdf`.

| Item | Result |
| --- | --- |
| Earlier misunderstanding | The logo had replaced the brand name in both Hero sections and footers, and on the app's opening screen. Six files were restored from the live version, and 5 added files were removed |
| Website | **All 33 finished files are identical to the live version's build.** So are 4 of 4 Hero screenshots |
| App screens | **6 of 6 images are identical:** home and opening screens, in Arabic and English |
| Hero photos | Never changed. Both are identical to the live version |
| Owner's file | JPG, 1,254 × 1,254 px, SHA-256 `9aa7ce2583bb0103592b55413e2d4314631cd4294d16cf07023c4dd250de22ee`. An exact copy is kept as `app_icon_source.jpg` |
| How the icon was made | The blank margin was removed, and the artwork was made smaller, keeping its proportions. Before resizing, all 89,023 pixels compared inside the circle matched the owner's file. Nothing was redrawn, recoloured or stretched |
| Adaptive icon (Android 8 and later) | The whole circle fits inside the 66 dp safe area, on white |
| Icon for older phones | The circle on a transparent background |
| Splash screen | **Not changed.** It shows a white car, not the A logo as an earlier report said. The launch settings name their own image, so the new icon does not replace it. Any change needs the owner's approval |
| iOS and Play Store icons | **Not changed.** They still use the old A logo. The saved Play Store banner still has the old name "Souq Cars" |
| Browser tab icon and sign-in pages | Not changed |

**Limit of the file:** the small "ASUAQ CARS" line is hard to read at normal icon
size. An original SVG or PDF, or a transparent PNG at least 2,048 pixels wide,
would be a better source.

## 11. Legal and privacy changes, and owner approvals

**No published legal text was changed.** The policy now online is dated 17
October 2026 and does not mention backups. The website and app describe account
deletion as permanent. That is true of the live service, but deleted data can
stay in backups until they expire.

The proposed Arabic and English wording is in a separate local draft,
`docs/PROPOSED-PRIVACY-WORDING.md`. **It is not published or part of the
proposed commit.** It covers what backups are for, the normal limit of about 5
weeks and why it can be longer, the limits of deletion, and accounts that come
back if a backup is restored.

| Decision | Why it is needed |
| --- | --- |
| Approve or change the wording | Until then, the policy does not mention backups |
| Choose how long to keep manual backups | They have no time limit. Two exist, from 17 October and 30 November, and neither has been deleted |
| Agree to delete those accounts again after a restore | The proposed wording promises this for accounts that can be identified, so it must be followed |
| Decide on the other draft legal changes | They are separate, not approved, and not in this commit |

The draft is not legal advice. A lawyer should review it if possible. The
terms, account deletion text, verification emails and monitoring were also
considered; the suggestions are in the draft.

## 12. Git commit and deployment information

**There is no Phase 2 commit yet**, because creating one needs approval. The
earlier ID `306ed7b` was a Git *tree* (a snapshot of the files), **not a
commit**. It had the `ALERT_EMAIL` bug and **must not be used.**

| Item | Value |
| --- | --- |
| Branch | `main`, the same as GitHub: `1ae1d95745529d21ad89feae742b19e6cce0afe7` |
| Live deployment | `1ae1d95`, created 30 November 2026 at 15:53:36 UTC; successful |
| Corrected code (tree) | `576c3bf91cea915f39aa41af6ba2f195cff34478`. The load test used this exact version |
| Final tested code (tree) | `456e7862c3567020ad3b2ad9fb53530f079553ef`. Compared with `576c3bf`, only the Android app icon, its test and updated documents changed. **The server and website code are identical.** Correcting two documents and adding the reports changes the final ID, which is given with the approval request |
| Staged files, stashes and new commits | None |
| Database structure changes | None |

**The proposed commit has 51 files:** 20 changed and 31 new

- **Server:** `server.ts`, `config.ts`, `searchEngine.ts`, `.env.example`,
  `services/otpService.ts` and `services/emailService.ts` (changed);
  `services/backup.ts`, `services/monitoring.ts` and `services/testAlert.ts` (new).
- **Operations:** the 4 files in `ops/offsite/`, `ops/monitoring/check-site.mjs`
  and `.github/workflows/site-monitor.yml` (new).
- **Tests:** `tests/config.test.ts` (changed); the backup, monitoring,
  operations, performance, email and email delivery tests (new).
- **Android app icon:** 2 source images and the 10 Android icon images
  (changed); the owner's source file and `app_icon_test.dart` (new).
- **Documents:** the runbook (changed), and the launch playbook, infrastructure
  report, this report, the execution report and the logo report (new). The last
  three also have a PDF. Six evidence pictures (new).

**Earlier unfinished work was kept and left out, except for the email work.**
All 78 uncommitted files were saved and checked against their checksums before
this work began. Only the Phase 2 parts of `server.ts` are included. The
earlier `emailService.ts` changes and their two test files are now included, as
explained in section 1. Legal drafts, AI limits, administrator notices,
personal settings and all earlier app changes are left out.

**Tests in a clean folder.** The code tests, website build, integration checks
and Flutter checks ran on the final tested tree. The startup and restore checks
ran on `b26229f2`, and the comparisons with the live version ran on `576c3bf`.
The server code is identical in all three. Reports and document corrections
were added afterwards and do not affect the code.

| Check | Command | Result |
| --- | --- | --- |
| Tests | `npm test` | **240 of 240 passed** |
| TypeScript | `npx tsc --noEmit` | **Passed** |
| Website build | `npm run build` | **Passed** |
| Integration, with a real server and test database | `node integration-v2.mjs` (a test script kept outside Git) | **23 of 23 passed** |
| Backup and restore with a copy of the real data | The new backup code and restore test | **Passed** |
| Production-mode starts | A local check script kept outside Git | **5 of 5 worked:** a mistyped alert address, an address on the site's domain, a new administrator, that administrator without `ADMIN_PASSWORD`, and the first automatic backup |
| Monitoring and speed regression tests | Part of `npm test` | **Passed** |
| Same results as the live version | Comparison scripts kept outside Git | **40 of 40, and 1,706 of 1,706** |
| Flutter | `flutter analyze`, `flutter test` | **177 passed, 5 skipped, 0 failed,** including 6 new app icon tests. No analysis errors or warnings (the same 37 notes as before) |

No test was weakened. **The new backup retention and off-site lock tests fail
on the old code.** The earlier Phase 2 test that required a bad `ALERT_EMAIL` to
be refused now checks the safer behaviour: alerts are turned off with a
warning, and the server still starts. The old test missed the bug because its
only valid example address had no "s". The app's existing tests were restored to the live version.

**Deployment approval checklist**

| # | Item | Status |
| --- | --- | --- |
| 1 | Commit SHA | Not created. It will be given after the commit is approved, and checked against the tested files before the push |
| 2 | Changes | The files above |
| 3 | Earlier unfinished work left out | **Yes, except for the email work listed above** |
| 4 | Tests | **All automated checks passed.** The 30-minute load test was not completed |
| 5 | Production backup | **Verified.** A new one will be made and verified just before the deploy |
| 6 | Off-site backup | **Verified** on the owner's computer. The new backup will also be downloaded and checked |
| 7 | Railway settings | Builder: Dockerfile. Dockerfile path: `Dockerfile`. Health check timeout: 120 seconds |
| 8 | Environment variables | **None added, removed or changed** for this deploy |
| 9 | Expected downtime | A short interruption while the old version stops and the new one starts. It was not measured |
| 10 | Rollback | Railway → **Deployments** → the `1ae1d95` deployment → **Rollback**. The data stays on the volume, and the database structure does not change. This works with today's variables. After any administrator change, read runbook §3 first. **Never replace the database** |
| 11 | Known limits | Section 15 |

**Proposed commit message:** "Harden production: backups, monitoring, safer settings and faster listings"

## 13. Production verification results

**These checks cover the version now live, `1ae1d95`. Phase 2 has not been
verified in production because it is not deployed.**

| Check on 1 December | Result |
| --- | --- |
| Health | `ok`. It had been running for about 24 hours without a restart at the last check |
| Website, listings, database and certificate | The full monitor check **passed** |
| Database | 229,376 bytes, last written on 28 November at 11:18:01 UTC. No leftover SQLite files |
| Uploads | 0 files, as before |
| Backups | The same 4 files as after the 30 November backup |
| Running version and mode | `1ae1d95`, production mode, Node 22.23.5 |
| Latest log lines | No errors |
| Second check, later the same day | The database, backups, variables and Railway settings were the same as in the first check |
| Public data | Earlier on 1 December, the IDs and details of the public cars, dealers and reels, and their view and reel-like totals, matched the copy made before the Phase 1 deploy |

**After an approved deploy:** check the log, `/api/health`, the home page,
public search, and the public pages, without opening existing listings or
reels. Then check the first automatic backup, the database structure and data,
the GitHub monitor, an off-site copy and a restore. Use only read-only checks,
and do not create test accounts or listings.

## 14. Data protection confirmation

- **No existing production record or uploaded file was changed, hidden or
  deleted**, including demo and test records. The database has not been written
  to since 28 November.
- **On 1 December, all checks were read-only:** one check inside the live
  service, Railway settings and logs, and public pages. Existing listings and
  reels were not opened, so their views did not increase. No accounts or
  listings were created.
- **The only files added to production during Phase 2** are the 30 November
  backup and its manifest, in `/data/backups`.
- Railway settings, variables, DNS, the volume and administrator accounts were
  not changed. Nothing was deployed or restarted.
- Tests that changed data used only fake data, or throwaway copies of the
  backup that have since been deleted.
- **Limits of these checks:** the public comparison did not cover follower or
  favourite counts, or hidden records. The database file's unchanged date is
  additional evidence that those records did not change either.

## 15. Remaining risks and limitations

**Decisions and information needed from the owner**

| # | What is needed | Blocks closure? |
| --- | --- | --- |
| 1 | Approve or decline the **commit, push and deploy**, including the Arabic email work | **Yes** |
| 2 | Approve the three **Railway settings** in section 4 | No, but recommended before the deploy |
| 3 | Email: access to **Brevo and DNS**, and a **real inbox**. Or accept the documented limitation | **Yes** |
| 4 | Choose an **unused administrator address**, test the current administrator's sign-in, and approve the steps in runbook §5 | **Yes** |
| 5 | Choose an **alert address**, and set up and test the GitHub, Railway and uptime alerts. Or accept an exception | **Yes** |
| 6 | After the deploy, approve the **daily off-site task**. Or accept an exception | **Yes** |
| 7 | Decide whether to **keep the splash screen** (recommended for now), and, for Phase 3, send a larger icon file if there is one | No |
| 8 | Accept the **capacity limits** in section 9 | **Yes** |
| 9 | Review the **privacy wording**, and decide how long to keep manual backups | No |
| 10 | Decide whether the repository stays public, and whether to set up a staging environment | No |
| 11 | Check, and approve deleting, the 11 old test-restore folders in the computer's temporary folder. They may hold account data | No |

**Until Phase 2 is live, do not remove only `ADMIN_PASSWORD`.**

**Remaining risks**

- **Until the deploy:** there are no automatic backups, and the site can slow
  down as people save favourites. Only the 30 November backup is current, so
  later changes would not be covered.
- **After the deploy, until off-site copies are set up:** automatic backups are
  on the same volume as the live data.
- **If the owner's computer is off or lost:** off-site copies stop, or may be
  lost. Keep another encrypted copy.
- **Restoring production has never been tried**, only restoring separate
  copies. Practise on a staging service first.
- **Capacity on Railway is unknown.** The results come from a laptop.
- The accepted security risks are in section 7.

## 16. Operating instructions and recovery

`docs/OPERATIONS-RUNBOOK.md` is the main guide. `docs/LAUNCH-PLAYBOOK.md` lists
the owner's steps in order.

| Task | Steps |
| --- | --- |
| Where backups are | **Server:** automatic backups in `/data/backups/auto/<UTC time>/`, manual ones in `/data/backups/`. **Owner's computer:** automatic copies in the `destination` folder named in `offsite-config.json`; manual copies in the private backup folder |
| Set up off-site copies | Runbook §1.2. After the deploy: create the configuration file, run `node ops/offsite/pull-backup.mjs` until it says `OK`, run a restore test, then install the task if approved: `powershell -ExecutionPolicy Bypass -File ops\offsite\install-task.ps1`. The task runs daily at 14:00 while signed in, or later if the computer was off. `-Remove` removes it and keeps the copies |
| Check a backup | `node ops/offsite/restore-test.mjs <backup folder>` must say `RESTORE TEST: PASSED`. For manual backups, use the separate manual tool |
| Fix a failed server backup | Read the `[backup] failed:` line in the log, fix the cause, and wait for the hourly retry. Make a manual backup in the meantime (runbook §3) |
| Fix a failed off-site copy | Read `last-run.json` in the copy folder, fix the cause and run the tool again. If a cut-off run left its lock, wait up to 3 hours. Earlier copies stay unchanged |
| Restore production | **Owner approval only:** runbook §1.4. Save the damaged data first, and never delete it. Delete again any accounts deleted after the backup was made |
| Go back to an older version | Runbook §3. **Check the `ADMIN_*` warning first** |
| Email, administrator and alerts | Runbook §4, §5 and §6 |

**Never run `railway config migrate`, replace the live database, or delete or
change the volume.**

## 17. Phase 3: Android release handoff

**Phase 3 has not started.** No Android bundle was built, and nothing was
uploaded to Google Play.

| Item | What is needed |
| --- | --- |
| Logo | Use it **only** for the external app icon, never in the Hero sections. An original SVG or PDF, or a transparent PNG at least 2,048 pixels wide, would be a better source |
| Launcher icon | **Ready.** Check it on real phones |
| Adaptive icon | **Ready:** the whole circle fits in the 66 dp safe area. Check it on real phones |
| Splash screen | **Not changed.** Keep the white car (recommended for now), or approve another option. For Android 12 and later, use a 288 dp canvas and keep the design inside the central 192 dp circle |
| Play Store | 512 × 512 icon, 1,024 × 500 feature graphic, new screenshots, and Arabic and English text |
| App package | Keep `com.souqcars.mobile_app`. The version today is `1.0.0+1`. Never reuse a version code already uploaded |
| App bundle | Build a **new** signed bundle, and test that exact file. **Do not upload the 28 November bundle**, because it does not include the Phase 1 fixes or the new app icon |
| Phone tests | At least two real phones, including an older one. Test dealer accounts across the website and app, using a test server. Also test photos, videos, permissions, sign-in and account deletion |
| Data safety and privacy | The answers must match the final app and the approved policy, including backups |
| Play testing | Personal accounts created after 13 November 2023 need a closed test with at least 12 testers for 14 days in a row. Check the current rule in Play Console |
| Signing key | Keep at least two encrypted, checked copies of the key and its passwords. Use Play App Signing |

Check Google's current sizes and rules again when Phase 3 starts.

## Sources

- Railway documentation, read on 30 November 2026: [Config as Code](https://docs.railway.com/config-as-code), [volume backups](https://docs.railway.com/volumes/backups), [health checks](https://docs.railway.com/deployments/healthchecks), [restart policy](https://docs.railway.com/deployments/restart-policy) and [Dockerfiles](https://docs.railway.com/builds/dockerfiles).
- The volume backup limit (0) came from Railway's read-only API for this project.
