# Asuaq Cars launch playbook

The owner's steps to launch. Each section says how to check the result.
Operations, recovery and monitoring details are in
[OPERATIONS-RUNBOOK.md](OPERATIONS-RUNBOOK.md); the current state is in
[PRODUCTION-INFRASTRUCTURE-REPORT.md](PRODUCTION-INFRASTRUCTURE-REPORT.md).

> **Production data rule: all existing production data stays exactly as it is,
> including demo and test records.** Nothing in this playbook asks anyone to
> delete, hide, suspend or edit existing records. Do not add test records to
> production.

## 0. Order

Phase 2 is live (`8d049d2`). What is left before launch, in order:

| # | Step | Where |
| --- | --- | --- |
| 1 | Approve and deploy the release-readiness update. Then check that limits are counted per visitor | Runbook §8 |
| 2 | Set up the encrypted R2 backups, and prove that one restores | Runbook §1.5 |
| 3 | Set up Brevo and the domain, and receive a code in a real inbox | §4 below |
| 4 | Decide what happens to the demo dealers and cars, before any public launch | §6 |
| 5 | Change the administrator's address | Runbook §5 |
| 6 | Set `ALERT_EMAIL`, send a test alert, and add an uptime service | §3 |
| 7 | Make the GitHub repository private, and approve the privacy wording | §6 |
| 8 | Android: closed testing first, then the public release | §8 to §10 |

## 1. Backups

Railway's own volume backups are not available on the current plan. After the
Phase 2 deploy:

1. Within a few minutes, `https://souq-elsyrat.com/api/health` shows
   `"backup":"ok"`. During the first hour, `"pending"` means the first backup is
   not finished yet.
2. The server log has a line starting `[backup]` that says `integrity ok`.
3. Set up the daily off-site copy and run one restore test (runbook §1.2 and §1.3).

**Check:** `last-run.json` shows `"ok": true`, and the restore test says `PASSED`.

## 2. Railway

Railway is retiring `railway.json`. Its documentation says **1 January 2027**,
but its command-line tool still says 1 December 2026. The saved settings should
keep the service working either way (runbook §2).

To remove the remaining doubt, set the builder to **Dockerfile** and the health
check timeout to **120** seconds in the service settings, and review the
changes before applying them. **Nothing about the volume may change. Never run
`railway config migrate`, `apply` or `cutover`.**

**Check:** the next deploy log says it uses the Dockerfile, `/api/health`
passes, and the volume is still mounted at `/data`.

## 3. Alerts

Follow the owner steps in runbook §6:

1. Turn on GitHub's email for failed workflows, and test it with a wrong address.
2. Add a dedicated uptime service.
3. Add Railway notifications for failed deploys and crashes.
4. After email works (§4), set `ALERT_EMAIL` and send a test alert.

**Check:** the GitHub test email, the uptime service's test alert and the
`ALERT_EMAIL` test alert all arrived.

## 4. Email

Emails are still sent from a Gmail address under the old name, and the domain
has no SPF, DKIM or DMARC records. Follow runbook §4 **in order**. Do not
change the sender in Railway until Brevo has verified the domain and sender.

**Check:** a code arrives in a real inbox (not spam) from
`Asuaq Cars <no-reply@souq-elsyrat.com>`, and works on the registration screen
of a separate test copy. Gmail's **Show original** says `PASS` for SPF, DKIM
and DMARC. Also check password reset.

## 5. Administrator

Choose an address that does not belong to any existing account, such as
`admin@souq-elsyrat.com`. **The address proposed earlier is already in use, so
it cannot be used.** Deploy Phase 2 first, then follow runbook §5. The existing administrator is left as it is.

**Check:** the new administrator can sign in at `/admin`, also after
`ADMIN_PASSWORD` is removed. `ADMIN_PASSWORD_FORCE_RESET` is gone.

## 6. Owner decisions

| Decision | Why it matters |
| --- | --- |
| **The demo dealers and cars (before any public launch)** | All 4 public dealers and 10 cars are the project's demo data, with stock photos, ratings without reviews, and phone numbers that could belong to real people. Nothing is changed without the owner's decision |
| The splash screen, and a larger file for the app icon | The splash still shows the white car on green. Keeping it is recommended until the owner chooses another design (options are in `ASUAQ_CARS_LOGO_CORRECTION_REPORT.pdf`). The circular logo (1 December) is **only** the Android app icon. An original SVG or PDF, or a transparent PNG at least 2,048 px wide, would be a better source |
| Legal texts: operator details, and how long backups keep data | The published privacy policy does not mention backups. Deleted data can remain in automatic backups for about five weeks |
| Keep the repository public or make it private | Anyone can read the code, documents and full history. Before changing it, read runbook §8 |
| Staging environment | A safe place to practise restores and test email |
| New dealers show a 5.0 rating with no reviews; listings say "fixed price"; dealers are called "certified" or "verified" | These can mislead buyers. Changes must not edit existing records |
| Text in English on Arabic pages, and the English website's right-to-left layout | Plan as a separate interface task |
| Moderator | Name someone before launch (§7) |

## 7. Moderation and dealers

The admin dashboard covers dealers, users, listings and reports. These tasks
apply to **new content after launch**. Any action on a record that existed
before launch needs the owner's approval.

| Task | Who | Target |
| --- | --- | --- |
| Approve or reject new dealers | Owner, until there is a moderator | Daily, within 24 hours of verification |
| Review reports | Owner, until there is a moderator | Daily; illegal or dangerous content at once |
| Check new listings for false prices or copied photos | Owner | Weekly |

The moderator hides clearly illegal new content at once, keeps the report and
tells the owner. Contact the authorities when the law requires it.

**What a new dealer does:** registers on the website or app with a valid
Egyptian mobile and WhatsApp number, accepts the terms, enters the emailed
code, and waits for approval. The dealer then completes their profile and adds
cars. Each car needs a make, model, year, a real price and at least one photo
(JPEG, PNG or WebP, up to 5 MB each, up to 10). Reel videos can be MP4 or MOV,
up to 100 MB. A new website listing also needs a mileage and a location. The
same account works on the website and in the app.

**Before approving,** check the business name, that someone answers the phone,
that the showroom is real, and that the photos are the dealer's own. Ask
dealers to write a description for every listing.

## 8. Upload key (Android)

Make sure there are at least two verified backup copies of the upload key and
its passwords **before** Phase 3:

1. Copy the keystore and `key.properties` to **two** encrypted places that are
   kept apart, such as an encrypted USB drive and a password manager. Never
   email them or add them to Git.
2. Check each copy: `keytool -list -v -keystore <copy>` must show the alias
   `upload` and the SHA-256
   `D5:55:ED:9D:2B:06:16:E2:99:FA:6C:2E:3B:35:A7:00:76:B9:60:7B:BA:32:A1:B7:B1:6B:4A:63:C3:E1:68:E5`.
3. Use **Play App Signing**. Google then keeps the app's signing key, and can
   reset this upload key if it is lost.

## 9. Phase 3: Android release

**Do not upload the app bundle saved on 28 November 2026.** It does not have
the Phase 1 fixes or the new app icon. Build a new signed bundle after the splash
and Play Store images are decided.

1. The Android launcher and adaptive icons are ready: check them on real phones.
   The circular logo must **never** be used in the website's or app's Hero
   section. Decide on the splash screen separately. The Play Store icon still
   uses the old A logo.
2. Keep the package name `com.souqcars.mobile_app`. Choose the version, and
   never reuse a version code that was already uploaded. Today's is `1.0.0+1`.
3. Build the signed bundle, record its SHA-256, and test that exact bundle.
4. Update the Play listing, screenshots, Data safety form and permission
   answers to match that bundle (the prepared answers are kept outside Git). Retake
   screenshots that show the old logo. The privacy policy must match the app
   and have the owner's approval.
5. A personal Play account created after 13 November 2023 must first run a
   closed test with at least 12 testers for 14 days in a row. Check this
   requirement again in Play Console.

## 10. Phone test

Use a separate test server, or Play's internal testing. Creating accounts or
listings on the live server is the owner's decision. Test on at least two
phones with different Android versions, including an older or low-memory one.

- [ ] First start, icon and splash screen, in Arabic and English
- [ ] Register, enter the emailed code, sign out and in, reset the password
- [ ] A dealer who registered on the website signs in to the app; one who registered in the app signs in on the website; both show the same listings
- [ ] Browse, search, filters, details, favourites, Call and WhatsApp
- [ ] Add a car with several camera photos; they look sharp and upright. Edit and delete it
- [ ] Post a reel; it plays. The photo and video pickers open without unexpected permission requests
- [ ] Report a listing and block an account
- [ ] Stays signed in after a day. A password change signs out other devices
- [ ] Airplane mode shows a clear message, and the app recovers afterwards
- [ ] Delete the test account
- [ ] Play Console's pre-launch report shows no crashes
