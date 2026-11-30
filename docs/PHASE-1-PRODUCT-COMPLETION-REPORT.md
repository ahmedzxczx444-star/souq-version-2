# Phase 1: Product completion report

Asuaq Cars, 30 November 2026. Local work only. Base commit `8b72548` (also the
deployed version). Nothing was committed, pushed or deployed.

## A. Executive summary

- **Shared account: proven both ways.** Using the real website and the real
  Android app against one isolated server and database, an account created on
  either client signed in on the other with the same email and password. It
  opened the same dealer and the same listings, and edits were visible both
  ways. No duplicate account or dealer was created (section E).
- **One P0 was found, caused by earlier work in this project (`8b72548`), and
  it is live in production.** A listing without a description (the field is
  optional) was stored as NULL. The website then showed a blank home page to
  every visitor. The app's code could not load such a record either, so its
  listings would have failed too. It was reproduced on the website, fixed and
  retested with the same database. **Production stays exposed until the owner
  approves a deploy.** Production data was not checked, so whether such a
  listing exists there today is unknown.
- **Eight P1 problems were found and fixed**, all on the website. Several P2
  problems were also fixed in both clients, the server and search (section C).
- **All automated checks pass:** backend 189/189, app 171 passed and 5
  skipped, integration 23/23, and website and Android release builds.
- **Limits:** some journeys were covered only by automated tests or not at all
  in this phase (sections D and F). Real email, live AI, physical phones and
  iOS were not tested.

## B. Baseline

Recorded before any file changed.

| Check | Baseline |
| --- | --- |
| Branch, HEAD | `main`, `8b72548` (same as `origin/main`), no stashes |
| Existing uncommitted work | 58 files, archived with checksums first |
| Backend tests | 170/170 |
| TypeScript, website build | Passed |
| `flutter analyze` | 38 info-level notes, no errors or warnings |
| `flutter test` | 162 passed, 5 skipped |

The baseline suites passed but none of them covered the P0. It was found by
comparing what the server stores with what each client reads.

## C. Implemented changes

Severity: P0 = essential product unusable; P1 = blocks a core journey;
P2 = wrong or misleading, with a way around it.

### C1. P0: one listing without a description blanks the website

- **Root cause:** `services/validation.ts` stored an empty description as NULL
  (a change made in `8b72548`). `CarCard` then called `.slice()` on it, and no
  error boundary limited the damage. The app's model also required this text.
- **Fix, in layers:**
  - Server: empty description and location are stored as `""`. One function
    (`services/carView.ts`) now prepares every car the API returns, so
    **existing NULL records are safe without changing them**.
  - Website: null-safe display and an `ErrorBoundary`, so one broken screen
    cannot blank the whole site.
  - App: missing or null text is read as `""`, so one incomplete record no
    longer stops a whole list from loading.
- **Tests:** server tests for all 6 kinds of endpoint with NULL data, plus app model tests.
- **Result:** reproduced on the website (`#root` empty, `Cannot read properties
  of null`), then fixed. With the same NULL record still in the database, the
  home page loads in both the development and built versions. The app showed a
  listing with no description or mileage in the end-to-end test. The old app
  failure was confirmed from its code, not reproduced on a device.

### C2. P1 problems (all on the website)

| # | Problem | Root cause | Fix (main files) | Verified |
| --- | --- | --- | --- | --- |
| 1 | **Multi-branch, chain, importer and official-agent dealers could not edit or delete listings, edit their showroom or post reels** | Both profile menu items opened a special dashboard without those tools | "My Listings" and "Edit Profile" for every dealer (`ProfileScreen`, `DealerDashboard`) | End-to-end with a multi-branch dealer |
| 2 | A listing with no mileage crashed its page, its card and the edit form | `.toLocaleString()` / `.toString()` on null | "Not specified" instead; the app too (`carOptions.ts`, `car.dart`) | Listing page and edit form in the website; app end-to-end; tests |
| 3 | A link to a deleted or hidden listing crashed; with no connection it loaded forever | The error body was treated as a car; no failure handling | Clear message, Back, and Retry when retrying can help (`DetailsScreen`) | In the browser |
| 4 | Back from a dealer page left a blank screen | Back always went to listing details, even with no listing selected | Back returns to the previous screen (`App.tsx`) | All Dealers → dealer → car → Back → Back |
| 5 | An unavailable dealer left a blank page | Errors and loading were not shown | Loading and error states (`DealerScreen`) | Type-checked; not opened in the browser |
| 6 | Failed actions looked successful or did nothing, and the server's reason was hidden (for example "Failed to add car") | Most API calls ignored errors or replaced the server's message | Nearly all API calls share checked handling; screens now show the failure (`api.ts` and the screens listed in C4) | 16 kinds of call tested; several in the browser |
| 7 | An ended session failed without explanation; a damaged saved session blanked the site | No handling of rejected sessions; unguarded `JSON.parse` | Signed out with a message; public pages stay open; damaged data is cleared (`App.tsx`) | In the browser; tests |
| 8 | **Suspended or rejected dealers disappeared from the admin dashboard, and hidden cars had no "show" button** | It listed only active and pending dealers, and had no unhide action | They stay listed with a status and a restore button (`AdminDashboard`) | Suspend/restore and hide/show in the dashboard |

### C3. P2 problems

| Problem | Fix | Verified |
| --- | --- | --- |
| Names and addresses were HTML-escaped when saved (`&` → `&amp;`, `12/3` → `12&#x2F;3`), so registration and profile edits stored them differently | Stored as typed. React and Flutter escape text when showing it; emails only use the name as a JSON field | End-to-end both ways; test. Text already saved this way is unchanged and can be corrected by editing the profile |
| A profile update without a name erased the showroom name | Refused with a clear reason | Test |
| Saving a multi-branch or chain profile on the website un-assigned its cars, staff and service centres | Their branch list is no longer sent (as in the app) | End-to-end: branch and car kept; server test |
| Fuel and gearbox differed: website cars had no fuel selected in the app's edit form; app cars showed English on the Arabic site; new website cars were always Automatic | Same values and translated labels in both clients, plus a gearbox field. Stored records are unchanged until edited | End-to-end; tests |
| An edit that left out fuel or gearbox cleared them | The stored value is kept | Test |
| Search: hybrids saved by the app were not found; `مليون` without a digit was ignored (including in the app's own suggestion); `بنزين` (petrol) was read as `بنز` (Mercedes-Benz) | Fixed in `searchEngine.ts` | Hybrid in the website search; the other two on live listing data; tests |
| Reels on the website: saved likes looked unliked after a reload, and the next tap removed them; guest likes looked saved; every scroll event counted as a view; shared links did not open the reel; no loading, empty or error state | Fixed (`ReelsScreen`, `api.ts`, `App.tsx`). Shared part links also open the part now | End-to-end, except the part link and the empty state |
| Add car: the video field asked for links the server always refuses; the "featured" box did nothing; editing was titled "Add Car" | File picker for the video, box removed (the server decides), correct title | Form and title in the browser; **a video added with a new car was not tried** |
| Editing an app-created listing on the website required fields that are optional in the app | Optional when editing; new website listings still require them | End-to-end |
| A video the browser could not read did nothing | Clear message (`AddReelScreen`) | In the browser |
| **Deleting a listing asked for confirmation with no text**; the price label and a profile heading were blank | Missing translations added; all 121 keys used now exist in both languages | In the browser; key check |
| App: Home and Reels kept old data after a dealer's changes; likes carried over between accounts; All Dealers and Featured Cars had no error state | Refreshed automatically; error and retry added | Home refresh, and All Dealers error/retry, in the app. The rest by code review and analysis |
| Invented details: "two hours ago" on every card, a made-up dealer name, Cairo as a default location; WhatsApp share text had an unusable photo link | Removed, or replaced with real data | "Two hours ago" gone in the browser; the rest by code review |
| The buyer's "My Listings" only showed a pop-up | Removed for buyers | In the browser |

### C4. Files

- **Server:** `server.ts`, `searchEngine.ts`, `services/validation.ts`; new `services/carView.ts`.
- **Website:** `App.tsx`, `main.tsx`, `types.ts`, `services/api.ts`,
  `services/imageUpload.ts`, `constants/translations.ts`, `CarCard` and these screens: Add Car, Add Reel,
  Admin Dashboard, Admin Reports, All Dealers, Auth, Dealer, Dealer Dashboard,
  Details, Favorites, Featured Cars, Home, Notifications, Part Details,
  Privacy & Security, Profile, Reels, Search Results, Smart AI, Unified Search
  and the Chain, Importer, Multi-Branch, Official Agent and Parts dashboards.
  New: `ErrorState.tsx`, `ErrorBoundary.tsx`, `carOptions.ts`.
- **App:** `car`, `dealer`, `reel` models, `json_converters`, `dealer_strings`,
  `car_filters`, `car_card`, and these screens: add car, car details, compare, featured cars,
  reels, search results, all dealers, dealer dashboard, dealer reels, edit
  profile. New: `car_options.dart`, `listing_strings.dart`.
- **Generated app code:** `car.freezed.dart` and `car.g.dart` were edited **by
  hand**, only to allow an unknown mileage, following the generator's own
  pattern. The generator cannot run with the installed Dart version (H4).
- **Tests:** new `tests/product-completion.test.ts`,
  `tests/website-errors.test.ts`, `mobile-app/test/product_completion_test.dart`;
  one test added to `dealer_tools_test.dart`. No test was removed or weakened.

## D. Feature verification matrix

**E2E** = done through the real screen this phase. **Auto** = automated tests
only. **Code** = reviewed, not run. **Not executed** = not tested this phase.

| Feature | Website | Mobile app | Backend | Verified result |
| --- | --- | --- | --- | --- |
| Dealer registration, terms, code check | E2E, wrong code refused | E2E, terms refusal | Auto | Passed (stand-in for the email, see E) |
| Login and logout; wrong password | E2E | E2E | Auto | Passed |
| Password change and session ending | E2E | E2E (signed out, old password refused) | Auto | Passed |
| Forgotten password | Not executed | Auto | Auto | Passed (automated only) |
| Account deletion | Not executed | Auto | Auto | Passed (automated only) |
| Dealer approval, suspend, restore | E2E | E2E (pending and approved states) | Auto | Passed |
| Showroom profile | E2E edit | E2E view | Auto | Passed; app edit is Auto |
| Create listing with photos | E2E | E2E | Auto | Passed |
| Edit listing, price, photos | E2E, incl. removing a photo | E2E, incl. adding a photo | Auto | Passed |
| Delete listing and its photos | E2E | Auto | Auto | Passed |
| Reserved status | E2E set | E2E view | Auto | Passed |
| Browse, details, dealer page | E2E | Home and details E2E, dealer page Auto | Auto | Passed |
| Text search | E2E | Not executed | Auto | Passed |
| Smart search without an AI key | Not executed | E2E | Auto | Works; its price-only wording bug was fixed and checked in the search engine, not in the app again |
| Smart search with live Gemini | Blocked | Blocked | Blocked | No AI key used locally |
| Filters, comparison | Code | Filters Auto; comparison not executed | N/A | Partly executed |
| Reels: post, play, like, share link | E2E | List and shared like E2E; posting Auto | Auto | Passed (app playback and sharing not tapped) |
| Favourites | E2E add | E2E view and remove | Auto | Passed |
| Report a listing, admin queue | Admin queue E2E | E2E report | Auto | Passed |
| Notifications | Screen: Code | Screen: Auto | Created in E2E | Creation passed; website screen not run |
| Call and WhatsApp buttons | Code | Code | N/A | Not tapped |
| Spare parts and orders | Code | Auto | Auto | No E2E this phase |
| Category dashboards (chain, importer, agent) | Code | Auto | Auto | No E2E this phase |
| No connection, retry | E2E (simulated) | E2E (server stopped) | N/A | Passed |
| Arabic, English, phone-size screen | Phone-size home and listing in English; Arabic at desktop size | Arabic E2E | N/A | No sideways scroll. **English layout runs right to left (H3)** |

## E. Shared account verification

**Environment:** one throwaway local server (port 3960), SQLite database and
uploads folder. The website ran in the browser. The app was a profile build
for `http://10.0.2.2:3960`, on an Android 15 emulator. It started with 5
users, 4 dealers and 10 cars. All external keys were blank, so no email was
sent and no AI service was called.

**The email step used a stand-in.** The normal registration flow issued each
code, and sending was simulated because no email key was set. The stored code
hash was then replaced with the hash of a known test code, which was typed
into the real screen and checked by the real server. Real email delivery was
not tested. Dealer A was approved in the real admin dashboard; dealer B
through the admin API.

| Identity | Created on | User ID | Dealer ID | Listing ID |
| --- | --- | --- | --- | --- |
| Dealer A (`dealer-a@e2e.test`, multi-branch) | Website | 6 | 5 | 11 |
| Dealer B (`dealer-b@e2e.test`, single branch) | App | 7 | 6 | 12 |

**Direction A (started on the website):**

1. Registered "Nile & Sons Motors", address `12/3 …`; a wrong code was refused, then the right one worked. Pending state seen, then approved.
2. Created listing 11 with two photos and no description. Signed out.
3. App: same email and password → **user 6**. Same name, phones, address and dealer type; same listing, photo order, Hybrid and Manual.
4. App: new price (1,050,000), description and a gallery photo → same record, 3 photos. The app's Home updated without a manual refresh.
5. Website: showed every app change, and the app's photo loaded.
6. Website: price 999,000, Reserved, first photo removed → that file returned 404 and the other two stayed.
7. App, still signed in: showed 999,000, Reserved.

**Direction B (started in the app):**

1. Refused without accepting the terms (no account created), then registered, verified, shown as pending, approved.
2. Created listing 12 with a gallery photo and no mileage, location or description. It appeared on the website home page.
3. Website: same email and password → **user 7, dealer 6**, showing only its own car. The price was changed to 635,000.
4. App: showed 635,000. A showroom name and description edited on the website also appeared in the app.

**Identity and ownership:**

- After both directions: 7 users, 6 dealers, 12 cars. Exactly two accounts and two dealers had been added, one dealer per account, with no repeated emails.
- Registering dealer B's email again in capitals: refused, "Email already exists".
- Dealer B editing or deleting listing 11: **403**. Using dealer A's photo: **400**. Dealer A's price did not change.
- Password changed on the website: the website stayed signed in, and the app was signed out on its next request. The old password was refused in the app and the new one worked.
- A like and a favourite made on the website appeared in the app under the same accounts. (The favourite used a buyer account verified directly in the test database.)

Dealer A's listing was deleted at the end to test deletion. Screenshots, logs
and the test database are in the session's temporary folder, which may be
cleared. Test passwords and codes are not in this report or the repository.

## F. Test results

Run after the last code change, except the emulator journeys: the app code did
not change after that build.

| Check | Command | Result |
| --- | --- | --- |
| Backend and website tests | `npm test` | **Passed: 189/189** (170 + 19 new) |
| TypeScript | `npx tsc --noEmit` | **Passed** |
| Website build | `npm run build` | **Passed** (main file 479 kB; was 474 kB) |
| Integration: real server and throwaway database | `integration-v2.mjs` | **Passed: 23/23** (plus 2 information lines) |
| App analysis | `flutter analyze` | **No errors or warnings.** Exits 1 because of 37 info-level notes (38 before) |
| App tests | `flutter test` | **Passed: 171; skipped: 5** (162 + 9 new). The 5 were skipped before too |
| App release build | `flutter build appbundle --release` | **Passed** (59.1 MB; build check only, not published) |
| App test build, Android 15 emulator | `flutter build apk --profile …` | **Passed**, used in section E |
| Built website, production mode, with its security policy (CSP) | Browser | **Passed.** The only console error was the 404 from a missing listing opened on purpose |
| Website in the development server | Browser | **Passed.** The only other errors were Vite's live-reload connection |
| Real email delivery | - | **Blocked**: needs a real key and inbox |
| Live Gemini search | - | **Blocked**: no key used locally |
| Physical Android phones | - | **Not executed**: owner, later phase |
| iOS | - | **Not executed**: needs a Mac |

The first version of the hybrid search fix was not actually saved, and its new
test caught that. It was then applied and passed.

## G. Regression verification

- **API:** no endpoint was added or removed, and no rate limit or
  authorisation rule was loosened. Three changes: a profile update needs a
  name, optional text is returned as `""` instead of null, and an omitted fuel
  or gearbox keeps its value.
- **Database:** no schema change or migration. Fixes for existing NULL records
  apply when data is read; a test confirms the records do not change. A
  database whose NULL listing was written by the old code also loads correctly
  with the new code.
- **Media:** `/uploads/...` and existing external image links work as before.
  Uploads, removals and deletions were checked end to end.
- **Earlier work:** 54 of the 58 files are byte-for-byte identical. The other
  4 (`server.ts`, `AuthScreen`, `SmartAIScreen`, `UnifiedSearchScreen`) were
  changed for this phase, and their earlier changes are still there. No
  tracked file is missing.
- **Generator incident:** the app's code generator deleted its 12 output files
  and then hung. They were restored from a backup made first, and matched Git
  exactly before the small manual change in C4.
- **Secrets:** a scan of all changed and new text files, including the test
  passwords used, found nothing.

## H. Outstanding issues

### H1. Critical

| Issue | Impact | Evidence | Required action | Blocks closure? |
| --- | --- | --- | --- | --- |
| **The P0 (C1) is still live in production** | One listing published without a description can blank the website for everyone. App builds made before this fix also cannot load that listing | Website crash reproduced with the code in `8b72548`; the app cause is in its old model | **Owner:** approve a commit, push and deploy, after a verified backup. Until then, ask approved dealers to always write a description | The fix is done. Protecting production is the blocker |

### H2. High

No other P0 or P1 is known in the local code. The other P1 fixes also reach
users only with that deploy.

### H3. Non-blocking (P2/P3)

None of these blocks closure.

| Issue | Impact | Evidence | Required action |
| --- | --- | --- | --- |
| P2: the website's English layout still runs right to left | Looks mirrored; text and buttons work | `src/index.css:17`, there since the first version | Fix in a UI phase, checking every screen |
| P2: new dealers show a 5.0 rating with no reviews | Misleading to buyers | `rating` is set to 5.0 at registration; seen on dealer B | Owner decision. Existing production ratings must not change |
| P2: every listing says "fixed price" and calls its dealer "certified", and the website's dealer page says "verified" | May be untrue | Fixed text on both clients | Owner decision on the wording |
| P2: some server messages appear in English on Arabic screens | Harder to understand | For example "At least 1 image is required" | Translate the messages |
| P3: the profile header shows the account name, not a changed showroom name | Two names may appear | Dealer B, after renaming the showroom | Decide whether they should match |
| P3: no "unban" action | A ban cannot be undone in the dashboard | No such endpoint | Decide whether it is needed |
| P3: image-only buttons on the app's details page have no screen-reader labels | Accessibility | Emulator accessibility tree | Add labels |

### H4. Owner actions

Only the first one affects this phase's closure.

1. **Approve or decline the production deploy (H1).**
2. **The saved release bundle is out of date.** `asuaq-cars-1.0.0-1-release.aab`
   (28 Nov, SHA-256 `498fa626…`) is unchanged but does not include these app
   fixes. Build and save a new one before any Play upload.
3. `docs/OPERATIONS-RUNBOOK.md` §5 and `docs/LAUNCH-PLAYBOOK.md` §5 suggest
   suspending, hiding or deleting demo dealers and test accounts. **That
   conflicts with your instruction to leave production data exactly as it is:
   do not follow those steps.** The documents were not changed.
4. Upgrade the app's code generator (freezed and Riverpod tools) in a separate
   task. It supports Dart 3.9; the installed SDK is 3.13.
5. Approve the legal texts and fill in the operator details (still open).

### H5. External dependencies

None block this phase: Railway's configuration deadline (1 Dec 2026, next
phase), Brevo domain setup and a real email test, volume backups, monitoring,
a Play Console account and physical phones.

## I. Production protection confirmation

- Nothing in this phase connected to Railway, the production database or the
  production site. No query, migration, script, test or setting change was
  run against them.
- **No production dealer, account, listing, reel, badge, status or uploaded
  file was viewed or changed, including demo and test records.**
- No commit, push, merge, branch, deploy, restart or app publication.
- All tests used throwaway local databases and generated test accounts. The
  end-to-end app was built for the local server and then uninstalled.
- The signing key file was not modified and still has its 17 October 2026
  date. The local release build was signed as usual and not uploaded.

## J. Phase closure decision

**COMPLETE WITH BLOCKERS**

The Phase 1 code is complete, and no P0 or P1 is known in it. The shared
account was verified in both directions, and all final automated checks passed
except where sections D and F say otherwise. The blocker is outside this
phase's permissions: **the P0 stays live in production until the owner
approves a deploy.**

## K. Next phase handoff

Phase 2 has **not** been started.

1. Decide on the deploy first (H1). Phase 1's changes sit on top of earlier
   uncommitted work, some in the same files, so review them together.
   `.claude/` and `analysis_options.yaml` hold the owner's own settings.
   Before deploying, make and verify a backup.
2. After deploying, check production with read-only page views: home, a
   listing, a dealer page and reels. Do not create test records there.
3. Check Railway's configuration before its 1 December deadline.
4. Build and save a new signed app bundle before any Play upload.
5. Keep the production data rule: existing records stay exactly as they are.
6. Useful next tests: the items in section D not covered end to end, mainly
   forgotten password and account deletion in both clients, a video added with
   a new car, spare-part orders and the category dashboards.
