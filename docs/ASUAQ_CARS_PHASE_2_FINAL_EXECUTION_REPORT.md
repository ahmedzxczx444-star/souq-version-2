# Asuaq Cars: Phase 2 final execution report

1 December 2026. Final status: **COMPLETE WITH BLOCKERS**.

**Corrected after the owner's clarification:** the circular logo is **only the
external Android app icon**. An earlier version of this report said it was also
used in the website and app. That was a misunderstanding and has been undone.
Evidence is in `ASUAQ_CARS_LOGO_CORRECTION_REPORT.pdf`.

Production still runs the Phase 1 commit `1ae1d95`. **No Phase 2 changes have
been committed, pushed or deployed.** This repository is public, so this report
leaves out secrets, internal IDs, email addresses and account details. Technical
details are in `docs/PHASE-2-PRODUCTION-INFRASTRUCTURE-REPORT.md`.

## A. Executive summary

**What was requested:** check the corrected Phase 2 version, add the official
logo, finish the load test and remaining checks, prepare the deployment for
approval, and deliver this report. Production must not change without approval.

| Area | Result |
| --- | --- |
| Final code | Built from the correct version, `576c3bf`. The unsafe earlier version, `306ed7b`, **was not used** |
| Official logo | **Prepared as the Android app icon only.** The website, and every app screen including the Hero, are identical to the live version |
| Automated tests | **Passed:** 240 of 240 tests, 23 of 23 integration checks, and 177 Flutter tests (5 skipped) |
| Backup and restore | **The production backup matches its copy on the owner's computer, and was restored successfully** on a separate copy |
| 30-minute load test | **Not completed.** The owner asked to stop it after 27 minutes. There were **no errors in 102,695 requests** |
| Production data | **No existing records or uploaded files changed** |
| Still needed | Deployment approval, email and DNS access, an administrator address, alert setup and off-site backup setup |

**Serious problems found and fixed before deployment:**

1. **`ALERT_EMAIL` could stop the server.** In the version proposed earlier
   (`306ed7b`), any alert address containing the letter "s" would have stopped
   the server from starting. It was never live.
2. **Logo in the wrong place.** The circular logo had replaced the brand name
   in both Hero sections and footers, and on the app's opening screen. It had
   also changed the Hero layout. Everything was restored from the live version.
3. **Rollback risk.** `1ae1d95` does not start if `ADMIN_PASSWORD` has been
   removed but `ADMIN_EMAIL` is still set. The runbook now warns about this.

## B. Implemented tasks

Except for checks and preparation, everything below is **built and tested
locally, but not approved for commit, deployed or verified in production**.
The owner has approved the logo design.

| Task | What was done | Main files | Status |
| --- | --- | --- | --- |
| Version check | Confirmed that `576c3bf` is a saved set of files (a Git tree), not a commit, and contains every expected fix | None | Completed |
| Alert address fix | Every valid address works. A mistyped one only causes a warning in the log | `config.ts`, `server.ts`, `tests/config.test.ts` | Tested locally |
| Test alert command | Sends a real test alert. It reports success only if Brevo accepts the email. Not used with a real address yet | `services/testAlert.ts`, `tests/monitoring.test.ts` | Tested locally |
| Backup retention | Keeps the newest 7, plus the newest from each of the previous 4 weeks. Manual backups are never deleted automatically | `services/backup.ts`, `tests/backup.test.ts` | Tested locally |
| Off-site copy lock | Only one copy can run at a time. If a run is cut off, its lock expires after 3 hours | `ops/offsite/pull-backup.mjs`, `tests/ops.test.ts` | Tested locally. The daily task is **not installed** |
| Arabic and English emails | Both languages, plain text and a 15-second limit. This was earlier unfinished work, so including it needs approval | `services/emailService.ts`, `tests/email.test.ts`, `tests/email-delivery.test.ts` | Tested locally |
| Android app icon | Launcher and adaptive icons made from the owner's file. The website and app screens are unchanged | `mobile-app/assets/branding/`, and 10 Android `ic_launcher` images | Tested locally and checked by eye |
| App icon test | Checks every size, the safe area, proportions and colour, and that no app screen can use the logo | `mobile-app/test/app_icon_test.dart` | Passed |
| Operations documents | Rollback warning, restore steps for deleted accounts, test alert steps, the 500-listing limit and the app icon | The runbook, launch playbook, and infrastructure and technical reports | Updated |
| Privacy wording | Arabic and English proposal, checked against how backups, off-site copies, recovery and account deletion work | `docs/PROPOSED-PRIVACY-WORDING.md` | Draft only. Not published, and **not** in the proposed commit |
| Railway, email, administrator and alert steps | Settings, instructions and rollback steps prepared | Runbook sections 2 to 6 | Prepared. Nothing changed in production |

**App icon details:** the owner's file is a 1,254 × 1,254 px JPG. An exact copy
(SHA-256 `9aa7ce2583bb0103592b55413e2d4314631cd4294d16cf07023c4dd250de22ee`) is
kept as `app_icon_source.jpg`. For the icons, the blank margin was removed and
the artwork was made smaller, keeping its proportions. Nothing was redrawn,
recoloured or stretched. **Limit:** the small "ASUAQ CARS" line is hard to read at
normal icon size.

## C. Tests and verification

**Versions tested:** the code tests, website build, integration checks and full
Flutter checks ran on tree `456e7862c3567020ad3b2ad9fb53530f079553ef`, which
has the corrected logo. The startup and restore checks ran on `b26229f2`, and
the load test and comparisons with the live version ran on `576c3bf`. The server
code is identical in all of them. **Isolated** means a clean folder, or a
separate server with test data or a temporary copy of the backup. There is no
staging environment.

| Test | Exact result | Pass or fail | Evidence | Where |
| --- | --- | --- | --- | --- |
| `npm test` | 240 of 240 | **Pass** | Includes backup, monitoring, security, email and speed tests | Isolated |
| `npx tsc --noEmit` | No errors | **Pass** | Exit code 0 | Isolated |
| `npm run build` | Built | **Pass** | Exit code 0 | Isolated |
| Integration checks | 23 of 23 | **Pass** | A real server with a test database. Includes one dealer trying to change another's data | Isolated |
| `flutter analyze` | 0 errors, 0 warnings, 37 notes | **Pass** | The same number of notes as before | Isolated |
| `flutter test` | 177 passed, 5 skipped, 0 failed | **Pass** | Includes 6 new app icon tests | Isolated |
| Production startup | 5 of 5 | **Pass** | Mistyped and valid alert addresses, a new administrator, the same administrator without `ADMIN_PASSWORD`, and the first automatic backup (about 60 seconds) | Isolated |
| Administrator access | Sign-in worked. Without signing in, the page tested returned 401 | **Pass** | New test database. More access checks are in the automated tests | Isolated |
| Restore test | 10 of 10 public cars and 4 of 4 dealers; integrity `ok`; 32 tables | **Pass** | Temporary copy of the production backup, deleted afterwards. Production has no uploads, so photo restoring was tested with sample files | Isolated |
| Backup retention, locking, cut-off and damaged downloads, checksums and sample uploads | All passed | **Pass** | Automated tests. The new retention and lock tests fail on the old code | Isolated |
| Same results as the live version | 40 of 40 responses and 1,706 of 1,706 searches | **Pass** | Compared with `1ae1d95`, using the same test data | Isolated |
| Website Hero compared with the live version | All 33 files of the finished website are identical, and so are 4 of 4 Hero screenshots | **Pass** | Arabic and English, on a phone and computer. No browser errors | Isolated |
| App Hero compared with the live version | 6 of 6 screen images are identical | **Pass** | Home screen at two phone sizes and the opening screen, in Arabic and English. Drawn in tests, **not on a phone** | Isolated |
| Android app icon | Correct in the app list and on the home screen | **Pass** | A debug-only test app on an Android 15 emulator without internet. The splash screen and Hero were unchanged. The only image bundled for its screens is the original Hero photo | Isolated |
| Monitoring script | Passed on the live site. Failed with code 1 when no server answered | **Pass** | Automated tests cover retries, late backups and failed checks | Production (read-only) and local |
| Brevo API key | HTTP 200 | **Pass** | Proves that the key works, **not that email is delivered** | Production (read-only) |
| Production health | `ok`, running for about 24 hours | **Pass** | The database, backups, variables and Railway settings were the same in both checks on 1 December. The latest log lines, read in the first check, had no errors | Production (read-only) |
| Backup and its copy | Checksums match | **Pass** | Database: `f9a65b0edc5f…` on the server and the owner's computer. The manifest matches too | Production (read-only) and local |
| `npm audit --omit=dev` | 1 moderate issue; none high or critical | **Accepted risk** | The `qs` package (section I) | Isolated |
| Search for secrets | None found | **Pass** | No secrets or private details of the types checked are in the proposed text files. The 2 matches are made-up test addresses. The live website's main code file had none on 30 November | Local and production (read-only) |
| 30-minute load test | 27 minutes recorded, 0 errors | **Not completed** | Details below | Isolated |
| Real email, alerts and administrator access in production | Not run | **Blocked** | Need the owner | - |

**Load test: 100 users and 1,000 listings. Stopped by the owner after 27 of 30
minutes.** It started at 15:19:15 UTC and used only test data, on a separate
local server on a laptop (Intel i7-11800H, 16 GB). Measurements were saved every
minute. **The 30-minute target is unverified.**

| Measurement | Result over the saved 27 minutes |
| --- | --- |
| Requests | 102,695 (63.4 per second) |
| Errors | **0 (0%)** |
| Response times | Average 29.1 ms, P50 21.6 ms, P95 81.2 ms, P99 150.8 ms, slowest 1,197 ms |
| CPU | Average 51.7%, highest 84.7% |
| Memory | Average 283 MB, highest 362 MB, with no steady rise |
| Database | No requests failed. After the sudden stop, the integrity check was `ok`, with no foreign key problems. Database time was not measured separately, and the final check of the server log did not run |
| Backup during the test | One, with integrity `ok` |
| Recording | One server sample about every 5 seconds. The longest gap was 5.1 seconds, so the computer did not sleep |
| Slowest actions (average) | Sign-in 87 ms, photo upload 64 ms, website page 44 ms |

**The slowdown:** the laptop was unplugged after 19 minutes (15:38:26 UTC,
Windows log). Responses slowed in that same minute; there was no gradual
slowdown before it. Unplugging is the most likely cause, but this was not
proven. The data also kept growing, and light document work was running on the
laptop.

| Part of the test | Requests | Errors | Average | P95 in each minute | Average CPU |
| --- | --- | --- | --- | --- | --- |
| Plugged in: first 19 minutes | 72,435 | 0 | 22.5 ms | 44 to 83 ms | 48% |
| On battery: next 8 minutes | 30,250 | 0 | 45.1 ms | 82 to 173 ms | 61% |

The other 10 requests came just after these 27 full minutes. **These laptop
results do not prove what Railway can handle.**

## D. Successful items

| Item | Evidence |
| --- | --- |
| Correct version used, with all expected fixes | File-by-file comparison |
| Alert address bug fixed and tested | Automated and startup tests |
| Retention and off-site copy lock fixed | New tests fail on the old code |
| Official logo prepared as the Android icon only, and the Hero sections kept | Same website files, screenshots and icon tests |
| All automated checks passed | Section C |
| Backup verified and restored on a separate copy | Checksums and restore test |
| Railway settings checked, with a before and after table | Section G |
| Brevo API key works | HTTP 200 |
| Administrator steps tested on a new database | Startup checks |
| Runbook updated with the rollback warning | Both versions' settings code was tested |
| Privacy wording prepared separately | Local draft |
| Earlier work protected | At the start of this final work, all 78 uncommitted files were copied and verified. Since then, 66 have not changed. The other 12 are Phase 2 files edited on purpose. The Phase 1 report and its PDF are kept, but not in this commit |

## E. Failed items and unexpected issues

| Issue | Reason | What was done |
| --- | --- | --- |
| **`ALERT_EMAIL` bug** in `306ed7b` | Backslashes were missing from the address check. The only valid test address had no "s", so the tests missed it | **Fixed and tested.** All Phase 2 code was checked for the same mistake, and none was found |
| **The logo was used in the wrong places** | The earlier instruction was misunderstood | **Undone.** 6 files were restored from the live version and 5 added files were removed. This also removed a layout problem it had caused: the Spare parts button had been covered in the app |
| **Two new app icon tests failed at first** | The icon tool rounds solid areas to 254 out of 255 at some sizes, which cannot be seen | The test now allows only that one step. All 6 tests pass |
| **A wrong statement about the splash screen** | An earlier report said it showed the old A logo. It shows a white car | Corrected. The splash screen was not changed |
| **An off-site safety test failed** during development | A new test left behind a file with the same name | The new test was fixed. The safety test was not changed |
| **Load test stopped for a fix** | The `ALERT_EMAIL` bug was found a few minutes into an earlier run | Stopped and restarted with the fixed code. The earlier run is not counted |
| **30-minute load test not completed** | The owner asked to stop it after 27 minutes. The laptop had also been unplugged | The saved results are reported. **It is not counted as a pass** |
| **Temporary check scripts had errors** | One startup script did not allow an empty database. A file check treated different line endings as changes. Two attempts to draw the app screens got stuck, and the first English image used the wrong language setting | All were corrected and run again. The proposed code was not affected |

## F. Incomplete items

| Item | Why it is incomplete | Needs the owner? | Exact next step |
| --- | --- | --- | --- |
| Commit, push and deploy | Not approved | **Yes** | Approve section G, item 1 |
| Automatic backups in production | They start with the deploy | **Yes** | After the deploy, check the first backup and restore a separate copy |
| Daily off-site copies | Need an automatic backup first, then setup | **Yes** | Follow runbook §1.2, then approve installing the task |
| Two Railway changes | Not approved | **Yes** | Approve section G, item 2 |
| Email domain, sender and real delivery | Need Brevo, DNS and a real inbox | **Yes** | Follow runbook §4 in order |
| New administrator | Needs an unused address and approval | **Yes** | Test the current sign-in, then follow runbook §5 |
| Working alerts | Need the deploy and account setup | **Yes** | Follow runbook §6, and confirm that each test alert arrives |
| Full 30-minute load test | Stopped after 27 minutes | **Yes** | Accept the limit, or run it again with the laptop plugged in throughout |
| Privacy wording | Needs review | **Yes** | Review the draft and make the decisions listed in it |
| New app icon on a real phone | Needs a new app build | No | Check it in Phase 3 |
| Splash screen | Handled separately from the app icon | **Yes** | Keep the current one (recommended for now), or choose an option in the logo report |

## G. Owner decisions required

**Nothing in this section has been done.** Approving one item does not approve
the others.

| # | Decision or information needed |
| --- | --- |
| 1 | **Approve or decline the commit, push and deploy** described below. This includes the Arabic and English email work |
| 2 | **Approve or decline the Railway changes** below |
| 3 | **Email:** give access to Brevo and DNS, or make the changes yourself, and choose a real inbox for testing. Or accept in writing that delivery is not proven |
| 4 | **Administrator:** choose an unused email address. Enter the current password yourself to test that sign-in, then approve runbook §5 |
| 5 | **Alerts:** choose one alert address. Set up GitHub, Railway and uptime alerts, or accept an exception in writing |
| 6 | **Off-site copies:** after the deploy, approve the daily Windows task, or accept an exception in writing |
| 7 | **Load test:** accept the 27-minute result and the capacity limits, or ask for another full test |
| 8 | **Privacy:** approve or change the wording, choose how long to keep manual backups, and decide whether to promise to delete accounts again after a restore |
| 9 | **Other decisions:** whether the repository stays public, whether to set up a staging environment, and whether to delete the 11 old test-restore folders on the owner's computer, after checking them. They may hold account data |

**DNS steps:** in Brevo, add `souq-elsyrat.com`. Copy its SPF, DKIM, DMARC and
other records **exactly**, and wait until Brevo verifies them. Keep the Google
verification record. **There are no exact DNS values here, because only Brevo
can provide them.** Then set `BREVO_SENDER_EMAIL=no-reply@souq-elsyrat.com` and
`BREVO_SENDER_NAME=Asuaq Cars`. Changing the sender before Brevo accepts it
would stop verification emails.

**Railway settings**

| Setting | Before (saved setting / live deployment) | Proposed |
| --- | --- | --- |
| Builder | Railpack / Dockerfile | **Dockerfile** |
| Dockerfile path | Empty / `/Dockerfile` | **`Dockerfile`** |
| Health check timeout | Empty / empty (Railway's default is 300 seconds) | **120 seconds** |
| Health check path | `/api/health` | No change |
| Start command | Empty (set by the Dockerfile) | No change |
| Restart policy | On failure, 10 retries | No change |
| Replicas and sleep | Live: 1 replica, sleep off | No change |
| Volume, database and uploads | `/data`, `/data/automarket.db` and `/data/uploads` | **Never change** |

**Deployment approval package**

| # | Item | Details |
| --- | --- | --- |
| 1 | Final code | Code tree `456e7862c3567020ad3b2ad9fb53530f079553ef`. Two documents were corrected and 6 report files and 6 evidence pictures added after it, and the final ID is given in the approval request. **There is no commit SHA** until a commit is approved |
| 2 | Files | **51: 20 changed and 31 new** (listed below) |
| 3 | Main changes | Automatic backups, off-site and restore tools, health checks, alerts and the GitHub monitor; safer administrator and alert settings; faster listings and search; Arabic and English emails; the Android app icon; tests and documents. **The website files do not change.** **No database structure changes** |
| 4 | Tests | Section C. The 30-minute load test is unverified |
| 5 | Backup | 30 November, 16:09:30 UTC, in `/data/backups`. Database SHA-256 `f9a65b0edc5fb579e4cea6da37ce51285905b91cc128e4fd6f89ff9b697d2fda`. **A new backup will be made, checked and restored on a separate copy before any deploy** |
| 6 | Off-site copy | On the owner's computer, with matching checksums |
| 7 | Railway changes | The builder, Dockerfile path and timeout above |
| 8 | Environment variables | **None for this deploy.** Email, alert and administrator changes are separate |
| 9 | DNS | **None for this deploy** |
| 10 | Email | The sender stays the same for now. Verification emails will include Arabic and English. Real delivery is still unproven |
| 11 | Administrator | No change in this deploy. **Until Phase 2 is live, do not remove only `ADMIN_PASSWORD`** |
| 12 | Downtime | A short interruption while Railway switches versions. Its length was not measured |
| 13 | Rollback | In Railway, go back to the `1ae1d95` deployment. Keep the database and volume. **If `ADMIN_PASSWORD` was removed, also remove `ADMIN_EMAIL` and `ADMIN_PASSWORD_FORCE_RESET` first** |
| 14 | Known risks | Section I |

**The 51 files**

- **Server (9):** `.env.example`, `config.ts`, `searchEngine.ts`, `server.ts`,
  `services/backup.ts`, `services/emailService.ts`, `services/monitoring.ts`,
  `services/otpService.ts` and `services/testAlert.ts`
- **Operations (6):** `.github/workflows/site-monitor.yml`,
  `ops/monitoring/check-site.mjs`, and `install-task.ps1`, `pull-backup.mjs`,
  `restore-test.mjs` and `run.ps1` in `ops/offsite/`
- **Server tests (7):** `backup`, `config`, `email-delivery`, `email`,
  `monitoring`, `ops` and `performance` (`.test.ts`, in `tests/`)
- **Android app icon (14, in `mobile-app/`):** `app_icon.png`,
  `app_icon_foreground.png` and `app_icon_source.jpg` in `assets/branding/`;
  the 10 `ic_launcher` and `ic_launcher_foreground` images (5 densities each);
  and `test/app_icon_test.dart`
- **Documents (9):** `OPERATIONS-RUNBOOK.md`, `LAUNCH-PLAYBOOK.md`,
  `PRODUCTION-INFRASTRUCTURE-REPORT.md`, and the technical report, this report
  and the logo report, each as Markdown and PDF
- **Evidence pictures (6):** in `docs/evidence/logo-correction/`

Proposed commit message: "Harden production and add the new Android app icon".

**After an approved deploy:** check the log, health, home page and public
search without opening any listings or reels. Check the first automatic backup
and its manifest, an off-site copy and the monitor. Check that the database
structure and existing records are unchanged. Record the time and commit SHA. If
the deploy fails, stop and follow the rollback steps. **Never replace the
database without separate approval.**

## H. Production safety

| Question | Answer |
| --- | --- |
| Was production data changed? | **No existing records or uploaded files were changed.** The database was last written to on 28 November. The only files added during Phase 2 are the 30 November backup and its manifest |
| Were production settings changed? | **No** Railway settings, variables or DNS records |
| Was a commit created? | **No** |
| Was code pushed? | **No** |
| Was anything deployed or restarted? | **No** |
| Were administrator or dealer accounts changed? | **No** |
| Were listings or reels opened during production checks? | **No**, so these checks did not add views |
| Backup | **Verified.** The server copy and off-site copy match |
| Restore | **Passed on a separate copy.** Nothing was restored to production |
| Was production load-tested? | **No** |
| Was this an external penetration test? | **No** |

## I. Risks and recommendations

| Risk | Recommendation |
| --- | --- |
| The fixes and automatic backups are not live | Approve the deploy after reviewing it. **Until it is live, do not remove only `ADMIN_PASSWORD`** |
| After the deploy, automatic backups are on the same volume as the live data | Set up the daily off-site copy, and keep another encrypted copy |
| Verification emails may be marked as spam or not arrive | Authenticate the domain, then test with a real inbox |
| Problems may go unnoticed | Set up alerts, and confirm that a test of each one arrives |
| Railway may be slower than the laptop | Start with up to about 100 users at the same time and about 200 listings, and watch CPU, response times, errors, memory and storage. Do not add replicas |
| The home page loads every listing | Load listings in pages **before there are about 500**. This limit is an estimate, not a test result |
| Restoring the live site has never been tried | Practise on a staging service |
| The privacy policy does not mention backups | Review the draft, if possible with a lawyer |
| The `qs` package has a moderate issue | `npm audit` says a fix is available, but a preview did not show what would change. **It was not applied.** Update and test it separately. The server does not use the affected version to read addresses, forms or JSON |
| Registration has no bot check; the container runs as root; the repository is public | Decide on each after launch. These are not new |
| The iOS and Play Store icons still show the old A logo, and the saved Play Store banner has the old name "Souq Cars" | Decide on these in Phase 3. No new app has been released, so phones still show the old icon |

## J. Final decision

**COMPLETE WITH BLOCKERS**

The code, Android app icon, tests, backup checks, documents and deployment package are
ready. Phase 2 is **not COMPLETE** because:

- Phase 2 is not deployed, so its fixes and automatic backups are not protecting
  the live site.
- Email delivery, administrator access, alerts and daily off-site copies are not
  proven in production.
- The load test did not reach 30 minutes, and the owner has not accepted its
  limits.

After an approved deploy and checks of the live version, Phase 2 can be marked
COMPLETE once administrator access is secure and the other items are done. The
closure rules allow the owner to accept the limits for email, alerts, off-site
copies and capacity in writing.

## K. Phase 3 handoff

**Phase 3 has not started. No Android release was built, and nothing was
uploaded to Google Play.**

| Item | What remains |
| --- | --- |
| Approved logo | Use it **only** for the external app icon, never in the Hero sections. An original SVG or PDF, or a transparent PNG at least 2,048 pixels wide, would be a better source |
| Launcher icon | **Ready.** Check it on real phones |
| Adaptive icon | **Ready:** the whole circle fits in the 66 dp safe area, on white. Check it on real phones. Android 13's optional one-colour icon was not made, because it would change the approved colours |
| Splash screen | **Not changed.** Keep the white car (recommended for now), or approve another option |
| Final signed AAB | Keep the package name `com.souqcars.mobile_app`, and never reuse a version code already uploaded. Build, sign and test a **new** bundle. **Do not upload the 28 November bundle:** it does not have the Phase 1 fixes or the new app icon |
| Physical device tests | Use at least two real phones, including an older one. Check the app icon, splash and Hero in Arabic and English, shared dealer accounts, photos, videos, permissions, sign-in, weak connections and account deletion. Use a separate test server |
| Google Play | 512 × 512 icon, 1,024 × 500 feature graphic, new screenshots, Arabic and English text, Data safety answers, the approved privacy policy, signing key backups, and closed testing if this account needs it |

Check Google's current requirements again when Phase 3 starts.

**Railway sources, read on 30 November 2026:** [volume backups](https://docs.railway.com/volumes/backups), [Config as Code](https://docs.railway.com/config-as-code), [health checks](https://docs.railway.com/deployments/healthchecks), [restart policy](https://docs.railway.com/deployments/restart-policy) and [Dockerfiles](https://docs.railway.com/builds/dockerfiles).
