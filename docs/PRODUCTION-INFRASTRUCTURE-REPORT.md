# Asuaq Cars production infrastructure

What runs in production and what still needs to be done, as checked on
**30 November and 1 December 2026**. How to operate it is in
[OPERATIONS-RUNBOOK.md](OPERATIONS-RUNBOOK.md). Evidence and test results are
in [PHASE-2-PRODUCTION-INFRASTRUCTURE-REPORT.md](PHASE-2-PRODUCTION-INFRASTRUCTURE-REPORT.md).
This repository is public, so this document has no secrets, internal IDs or
account details.

**Status words:**

- **Live:** in production now, and checked.
- **Ready:** built and tested locally, but works only after the Phase 2 deploy
  or the step given.
- **Owner:** needs the owner's accounts, access or approval.

> **Production data rule: all existing production data stays exactly as it is,
> including demo and test records.** Nothing here asks anyone to delete, hide,
> suspend or edit existing records.

## 1. Architecture

```
Website visitors ─┐                          ┌─ React website (built files)
                  ├─ HTTPS ─ Railway proxy ─ one Node.js server (Express)
Android app ──────┘                          ├─ SQLite:  /data/automarket.db
                                             └─ Uploads: /data/uploads
                                                  both on one Railway volume at /data
The server connects to: Brevo (verification codes) · Google Gemini (smart search)
```

- The website and app share one server, database and set of accounts.
- There is exactly **one** server process. SQLite needs a single server writing
  to it, and Railway does not run several copies of a service with a volume.
- Rate limits are kept in memory, so a restart resets them.

## 2. Railway

| Setting | State |
| --- | --- |
| Plan | Hobby |
| Source | GitHub `main`; a push deploys. Phase 1 commit `1ae1d95` is **live** |
| Build | `Dockerfile` (Node.js 22). The saved builder is *Railpack*; `railway.json` sets the Dockerfile, and a root Dockerfile is also detected automatically. **Owner:** set it to Dockerfile explicitly |
| Start command | None; set by the Dockerfile |
| Health check | `/api/health` (during deploys only). `railway.json` asks for 120 seconds, but the live deployment shows no custom timeout (Railway's default is 300 seconds). **Owner:** set it to 120 explicitly |
| Restart policy | On failure. The saved settings and live deployment use 10 retries; `railway.json` asks for 5 |
| Replicas, region | 1, in Europe |
| Sleep when idle | Off |
| Railway notifications | **Owner:** no notification rules are set up |
| `railway.json` retirement | Railway's documentation says 1 January 2027; its CLI says 1 December 2026. The service should keep working either way (runbook §2) |

## 3. Storage

| Item | State |
| --- | --- |
| Volume | 5 GB, ext4, mounted at `/data`, 1% used: **live**. 5 GB is the largest size on this plan |
| Database | `/data/automarket.db`, 229 KB, 32 tables. Rollback journal mode (not WAL); no leftover journal files |
| Uploads | `/data/uploads`: no files yet; no record refers to an uploaded file |
| Safety checks | The server refuses to start on Railway without a volume, with its data outside the volume, outside production mode, or with an unexpectedly empty database |
| Upload limits | By default, 500 MB per dealer. Uploads pause below 512 MB free |

## 4. Backups and restore

| Item | State |
| --- | --- |
| Railway volume backups | **Not available on this plan** (limit 0). There are none, and no schedule |
| Manual backup | **Done** (30 November 2026, 16:09 UTC). It is on the volume, with a verified copy off-site. Checked again on 1 December: both copies match, and the live database had not been changed since 28 November |
| Restore test | **Passed** with both the production code and the Phase 2 code, on separate copies of that backup |
| Automatic daily backups | **Ready:** start with the Phase 2 deploy. The newest 7 are kept, plus one for each of the previous 4 weeks |
| Daily off-site copy | **Ready:** needs the deploy, then installation. **Owner.** Copies are kept for 35 days, and always at least the newest 7 |
| Backup alerts | **Ready:** server log and health, the GitHub daily check, and a message box if the off-site copy fails. Email also needs `ALERT_EMAIL` |
| Restore procedure | Runbook §1.4. Tested on separate copies, never on production |

Deleted data can remain in automatic and off-site backups for about five
weeks. The published privacy policy does not mention this yet. **Owner.**

## 5. Email

| Item | State |
| --- | --- |
| Sending verification codes | Built and tested locally. **Delivery to a real inbox has not been tested** |
| Sender | A Gmail address under the old name "Souq Cars". **Owner** |
| Domain authentication | SPF, DKIM and DMARC: **none**. MX: none. The existing Google verification record must be kept. **Owner**, with the exact records from Brevo |
| API key | Stored only in Railway variables. Brevo accepted it on 1 December. Not found in the repository or the website's main code file |
| Failed sending | Users see an error, not "sent". Three failures in a row show in health (**ready**) |
| Arabic and English, plain text, 15-second limit | **Ready:** tested, and part of the Phase 2 deploy |

## 6. Administrator and sessions

| Item | State |
| --- | --- |
| Passwords | All stored with bcrypt: cost 12 for the administrator, 10 for everyone else |
| Administrator password reset | Never by email; only through Railway variables. Each password value is applied only once |
| An administrator address the owner controls | **Owner:** not set up. The address first proposed is already used by another account (runbook §5) |
| Old administrator variables | **Owner:** remove them after the new administrator can sign in |
| Safer administrator settings | **Ready:** removing the password can no longer stop the server, and a Gmail administrator with dots in the address can sign in |
| Sessions | Last 7 days. A password change, ban or suspension ends existing sessions |

## 7. Security

- **Checked live:** HTTPS redirect, CSP, HSTS, `nosniff` and `X-Frame-Options`.
  Another site received no access through CORS, and the protected routes that
  were tried returned 401. Private file paths did not return any private files,
  and no upload folder listing is available.
- **Critical and high findings:** all the ones found during Phase 2 are fixed
  in the Phase 2 code. They are **not live** until it is deployed. Details are
  in section 7 of the Phase 2 report.
- **Accepted for now:** one moderate issue in a package (`qs`) that Express
  uses. The server uses Node's simple parser for addresses, and forms and JSON
  do not use the affected version.
- **Low:** the container runs as root. Missing page addresses return the home
  page (without any private files). Anyone with many addresses can still
  register unverified accounts.
- **Owner:** the repository is **public** (runbook §8).

## 8. Monitoring and alerts

| Item | State |
| --- | --- |
| `/api/health` | **Live:** database only. **Ready:** storage, backups and email too |
| GitHub site monitor | **Ready:** starts once it is on `main`. The same script passed against the live site, and exits with an error for a site that is down. **GitHub email not tested yet** |
| Server alerts | **Ready:** failed backup, low storage and repeated errors. Email needs `ALERT_EMAIL`. **Owner.** A mistyped address cannot stop the server, and a command sends a real test alert (runbook §6) |
| Dedicated uptime service | **Owner:** recommended |
| Railway deploy and crash alerts | **Owner:** not set up |

Steps, alert rules and recovery are in runbook §3 and §6.

## 9. Capacity

Measured on a developer laptop with realistic test data. It is **not a
production guarantee**. Results, limits and recommendations are in section 9
of the Phase 2 report. Two performance problems were fixed, along with a
setting that dropped idle connections (**ready**). The main remaining limit is
that the listings page loads every listing at once.

## 10. App icon and branding

The owner's circular logo (a 1,254 × 1,254 px JPG) is **only the external
Android app icon**. **Ready:** the Android launcher and adaptive icons use it,
and appear with the next app release.

| Item | State |
| --- | --- |
| Source files in `mobile-app/assets/branding/` | `app_icon_source.jpg` (the owner's exact file), `app_icon.png` and `app_icon_foreground.png`. The app does not bundle them as images, so no screen can show them |
| Android icon images | The 10 `ic_launcher` files for all five screen densities. The whole circle fits in the 66 dp safe area, on white |
| **Website and app Hero sections, footers and opening screen** | **Protected, and identical to the live version.** Do not use the circular logo there |
| Splash screen | **Not changed:** a white car on green. Any new design needs the owner's approval |
| iOS icons, Play Store icon and local Play assets | **Not changed.** They still use the old A logo. `dart run flutter_launcher_icons` would also replace the iOS icons, so set `ios: false` first to update only Android |

Evidence is in `ASUAQ_CARS_LOGO_CORRECTION_REPORT.pdf`.

## 11. Still needed for Phase 3

Checks of the new Android icon on real phones, decisions on the splash screen
and Play Store images, a new signed app bundle, tests on real phones, updated Play information, and
verified backups of the signing key. The bundle saved on 28 November 2026 does
not have the Phase 1 fixes and must not be uploaded.

## 12. Recovery

See runbook §3 (incidents) and §1.4 (restore). During any recovery, never
delete or overwrite the database, the volume or its files.
