# Asuaq Cars: post-audit remediation report

Date: 28 Nov 2026. Base: commit `baf9caf` (deployed). All changes are local and
uncommitted; nothing was pushed, deployed or run against production. The
only production access was two read-only queries (record ids and counts).

**Verdict: READY AFTER REMAINING OWNER ACTIONS.** Every P0 and P1 code issue
from the audit is fixed and covered by tests, plus one new high-severity
issue found during the work (F-18). What remains needs the owner: deploying
these changes, moving the admin to an owner-controlled email, enabling
volume backups, and hiding the demo content.

## 1. Issue resolution matrix

| Issue | Severity | Problem | Fix | Tests | Status |
| --- | --- | --- | --- | --- | --- |
| F-00 | Critical | Admin password could be reset through a mailbox on a third-party domain | Self-service reset refused for `super_admin` on all three paths (`send-otp`/`resend-otp`, `forgot-password`, `reset-password`), with the same answer as an unknown address; admin recovery only through server variables | `hardening.test.ts` F-00 (4) | Fixed in code; email migration needs owner (runbook §4) |
| F-01 | High | Hourly verification-email cap never applied (timestamp format mismatch) | SQLite-side time window; check and record in one synchronous transaction (no race); unreadable times count as recent; failed sends count | `otp-limits.test.ts` (10) | Fixed |
| F-02 | High | Any user could fill the volume through rejected uploads | Role, showroom status, quota and free space checked before a byte is written; bytes sniffed after; every refused, failed or interrupted upload removed; per-dealer quota; free-space reserve for the database | `hardening.test.ts` uploads (8), `media.test.ts` (5) | Fixed |
| F-18 (new) | High | Stored XSS: a "photo" named `x.html` was saved and served as an HTML page from the site | Stored names and extensions come from the verified content type; uploads served with a sandboxing CSP | `hardening.test.ts` | Fixed (reproduced on `baf9caf` first) |
| F-03 | High | Production shows only demo dealers | Cleanup plan with record ids (runbook §5) | n/a | Needs owner approval |
| F-04 | High | One stale manual backup | Backup schedule, RPO/RTO, Railway checklist, DR procedure (runbook §1–2) | n/a | Needs owner approval |
| F-05 | High | 25 dependency advisories (2 critical, 12 high) | `npm audit fix` within semver, `ws` removed, Express query parser switched to Node's (keeps the pinned `qs` off the request path) | full suites | 25 → 1 moderate (`qs` under Express 4, not reachable) |
| F-06 | Medium | Admin dealer delete: 500 after partial deletion | Uses the transactional account erasure; all or nothing | `hardening.test.ts` (incl. forced-failure rollback) | Fixed |
| F-07 | Medium | Unused, unauthenticated WebSocket server | Removed | `hardening.test.ts` | Fixed |
| F-08 | Medium | Admin user delete always 409 | Uses the account erasure (history kept, anonymised) | `hardening.test.ts` | Fixed |
| F-09 | Medium | Password change left other sessions signed in | Token version bumped; fresh token returned and stored by both clients | `hardening.test.ts`, `website-api.test.ts`, Flutter `settings_test` | Fixed |
| F-10 | Medium | Car fields unvalidated (text years and prices, `javascript:` images) | `services/validation.ts`; images only this dealer's uploads, inline images stored as files, or images already on the record | `hardening.test.ts`, integration run | Fixed |
| F-11 | Medium | No bot protection | reCAPTCHA cannot be enabled while the app sends no token; endpoints hardened instead (working limits, codes only for pending registrations, change-email codes removed) | `hardening.test.ts` | Partly fixed; full fix needs an app-compatible check (runbook §6) |
| F-12 | Medium | No CSP, site frameable | CSP (production), `X-Frame-Options: DENY`, `frame-ancestors 'none'`, referrer policy | Browser check of the production build: 0 violations | Fixed |
| F-13 | Low | Admin password variables left in Railway | Procedure (runbook §4) | n/a | Needs owner approval |
| F-14 | Low | Rating a missing dealer: 500 | 404; ratings must be whole numbers 1–5 | `hardening.test.ts` | Fixed |
| F-15 | Low | Rejected request still started the cooldown | Cooldown released when the request is refused | `hardening.test.ts` | Fixed |
| F-16 | Low | Unknown `/api` paths returned the website | JSON 404 for `/api/*` and `/uploads/*` | `hardening.test.ts` | Fixed |
| F-17 | Low | Test accounts in production | Ids listed (users 6, 7, 8, 9, 11) | n/a | Needs owner approval |
| O-01 | Medium | Sessions ended every hour | 7-day tokens renewed by both clients on start (`POST /api/auth/refresh`); every revocation still immediate | `hardening.test.ts`, `website-api.test.ts` | Fixed |
| O-02 | Medium | Multi-step writes without transactions | Car delete (dealer and admin), reel delete, profile + branches, car create + reel, part create/update/delete | `hardening.test.ts` | Fixed |
| O-03 | Medium | App uploaded uncompressed photos | Picker resizes to 2048 px, JPEG 85, orientation applied; website shrinks large photos too | Flutter `dealer_tools_test` | Fixed |
| O-04 | Medium | 50 MB bodies everywhere | 1 MB JSON; 12 MB only on routes that still accept an inline image; 100 KB forms; tight multipart limits | full suites | Fixed |
| O-05 | Medium | No staging | Proposal (runbook §3) | n/a | Needs owner approval |
| O-06, O-07 | Low | Orphaned uploads | Quota, cleanup on delete, abandoned uploads pruned after 48 h | `media.test.ts`, `hardening.test.ts` | Fixed |
| O-16 | Low | Unbounded cooldown map | Expired entries pruned | n/a | Fixed |
| O-19 | Low | 639 kB bundle; cramped phone search | 18 screens lazy-loaded (main bundle 473 kB); search row stacks under 640 px | Build; browser check | Fixed |

Not changed (P2, unchanged from the audit): O-08 paging, O-09 password
length, O-10 server-side block filtering, O-11 view counters, O-12 parts and
importer checks, O-13 name escaping, O-14, O-15, O-17, O-18. Also noted: the
`xss-clean` middleware runs before the JSON parser and has never sanitised
bodies (left as is: moving it would mangle inline images); official offer
images are still stored inline.

## 2. Files changed

| File | Change | Issues |
| --- | --- | --- |
| `server.ts` | Admin reset rule; upload gate and content checks; car validation and image resolution; transactional deletes via shared helpers; admin deletes through account erasure; session renewal endpoint, 7-day tokens, password change revokes sessions; CSP and frame headers; per-route body limits; query parser; cooldown fix; 404 for unknown API and upload paths; WebSocket removed; abandoned-upload pruning | F-00 F-02 F-05 F-06 F-07 F-08 F-09 F-10 F-11 F-12 F-14 F-15 F-16 F-18 O-01 O-02 O-04 O-06 O-07 O-16 |
| `services/media.ts` (new) | Content sniffing, quota and free-space rules, file bookkeeping (`media_files`, additive table), release and prune | F-02 F-10 F-18 O-06 O-07 |
| `services/validation.ts` (new) | Car field validation | F-10 |
| `services/otpService.ts` | Time window fixed; atomic check-and-record | F-01 |
| `services/accounts.ts` | `selfServiceResetAllowed` | F-00 |
| `routes/parts.ts` | Part images validated; transactions; files released | F-10 O-02 O-07 |
| `src/services/imageUpload.ts` (new) | Website photo shrink and upload | F-10 O-03 |
| `src/screens/AddCarScreen.tsx`, `AddPartScreen.tsx`, `DealerDashboard.tsx` | Photos and logo uploaded as files | F-10 O-04 |
| `src/services/api.ts`, `src/App.tsx` | New token after password change; session renewal; lazy screens | F-09 O-01 O-19 |
| `src/screens/HomeScreen.tsx` | Search row stacks on phones | O-19 |
| `mobile-app/lib/...` (6 files) | Token after password change; renewal on start; photo compression; refresh endpoint | F-09 O-01 O-03 |
| `package.json`, `package-lock.json` | `ws` removed; compatible security updates | F-05 F-07 |
| `tests/*` (4 new files, 4 adjusted) | 46 new backend tests; fixtures now use a real MP4 header and real uploads | all |
| `mobile-app/test/*` (2 files) | Fake repository signature; token stored; picker settings | F-09 O-03 |
| `DEPLOYMENT.md`, `docs/OPERATIONS-RUNBOOK.md` (new) | New settings; backups, DR, staging, admin migration, demo cleanup, bot protection | F-03 F-04 F-11 F-13 F-17 O-05 |

Existing behaviour kept on purpose: an unknown listing status still falls
back to "available"; images already on a listing (including older external
ones) stay valid when it is edited.

## 3. Tests (exact commands, 28 Nov 2026)

| Command | Result | Audit baseline |
| --- | --- | --- |
| `npm test` | 164 passed, 0 failed, 0 skipped | 118 passed |
| `npx tsc --noEmit` | exit 0 | exit 0 |
| `npm run build` | exit 0; main JS 473.54 kB (136.58 kB gzip) | 638.76 kB (167.54 kB) |
| `npm audit --omit=dev` | 1 moderate (`qs` 6.14.3 pinned by Express 4; query parsing moved off it) | 25 (2 critical, 12 high) |
| `flutter analyze --no-pub` | 0 errors, 0 warnings, 38 info lints (unchanged) | same |
| `flutter test --no-pub` | 162 passed, 5 skipped (opt-in live checks), 0 failed | 161 passed, 5 skipped |
| `flutter build apk --debug --dart-define=API_BASE_URL=http://10.0.2.2:3000` | exit 0: the app compiles for Android (the signed release needs the upload key and was not rebuilt) | not run |
| Integration run (isolated server, real `server.ts`) | 5/5 website–app scenarios passed; restart persistence passed; every defect it found is fixed | 5/5, 8 defects |
| Production build in a browser (local, production mode) | renders at 375 px and desktop; 0 CSP violations; fonts and reCAPTCHA load; new photo upload creates and shows a listing | n/a |

## 4. Production operations still requiring approval

1. Deploy these changes (commit, push to `main`; Railway deploys).
2. Enable Railway volume backups; take and verify a fresh backup (runbook §1).
3. Move the admin to an owner-controlled email; remove `ADMIN_PASSWORD` and `ADMIN_PASSWORD_FORCE_RESET` (runbook §4).
4. Suspend (or delete) demo dealers 1–4; delete test accounts 6, 7, 8, 9, 11; decide on pending dealer 14 and the verified test-domain account (runbook §5).
5. Decide on bot protection for the app (runbook §6).
6. Create the staging environment (runbook §3).
7. Build, sign and test a new Android release with the app changes (version 1.0.0+2 or higher).
