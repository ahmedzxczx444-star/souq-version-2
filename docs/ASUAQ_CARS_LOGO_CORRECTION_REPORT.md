# Asuaq Cars: logo correction and Android app icon report

1 December 2026. **Final status of this task: COMPLETE.** The Hero sections are
restored and verified, and the Android app icon is ready. **Nothing has been
committed, pushed, deployed or released.** Phase 2 as a whole is still COMPLETE
WITH BLOCKERS, for the reasons in its own report.

## 1. Summary

The owner clarified that the green circular logo is **only the external Android
app icon**. My earlier work had misunderstood this and put the logo in the Hero
sections.

| Requirement | Result |
| --- | --- |
| Website Hero unchanged | **Verified.** All 33 files of the finished website are identical to the live version's build, and 4 of 4 Hero screenshots are identical |
| App Hero unchanged | **Verified.** The app's screen code and Hero photo are identical to the live version, and 6 of 6 screen images are identical |
| Circular logo used only as the app icon | **Verified** in the Android test app: it is the launcher icon, and the only image bundled for the app's screens is the original Hero photo |
| Artwork kept exactly | **Verified.** Nothing was redrawn, recoloured, stretched or cropped. Only the blank margin was removed, and the artwork was made smaller evenly |
| Splash screen | **Not changed.** Options are ready for review (section 7) |
| Other Phase 2 work | **Kept.** The server code is identical to the version already tested |

**"Live version"** means commit `1ae1d95`, the version now in production.

## 2. What was inspected

- Every file in the earlier proposal (tree `0af9d2fd`) that mentioned the logo,
  and every website and app file that differed from the live version.
- Both Hero photos, and the code for the Hero sections, footers and the app's
  opening screen.
- Android's launcher and adaptive icons, app manifest and splash settings, and
  the settings of the tools that make them.
- The iOS icons, Play Store images and project documents.

**Files affected by the misunderstanding**

| File | What was wrong | Action |
| --- | --- | --- |
| `src/screens/HomeScreen.tsx` | The logo replaced the name in the website's Hero and footer, and the Hero spacing changed | Restored |
| `home_screen.dart` | The same in the app, and its Hero was 560 high instead of 500 | Restored |
| `splash_screen.dart` (the app's opening screen) | The logo replaced the name | Restored |
| `pubspec.yaml` | It added the logo to the images the app's screens could use | Restored |
| `core_flows_test.dart` and `widget_test.dart` | Changed to match the wrong layout | Restored |
| `src/assets/logo.jpg`, `BrandLogo.tsx`, `mobile-app/assets/images/logo.jpg`, `brand_logo.dart` and `brand_logo_test.dart` | Added only for the wrong placement | Removed |

**The Hero photos were never changed.** Both are identical to the live version.

## 3. What was changed

1. **Restored 6 files** from the live version. None of them had contained any of
   the owner's unfinished work. **The 5 added files were removed.** All 93
   uncommitted files were first copied and checked, so the earlier state can be
   recovered.
2. **Prepared the Android icons** (section 5).
3. **Added one test file with 6 tests:** `mobile-app/test/app_icon_test.dart`.
   They check all five screen densities for size, proportions, position, colour
   and the safe area. They also check that no screen can use the logo, and that
   the splash screen keeps its own image.
4. **Corrected the project documents** that described the wrong placement: the
   launch playbook, the infrastructure report and both Phase 2 reports. One had
   also said that the splash screen shows the old A logo. It actually shows a
   **white car**.

## 4. What was deliberately left unchanged

| Item | Status |
| --- | --- |
| Website and app Hero: photo, name, layout, position, colours and overlays | **Identical to the live version** |
| Website and app footers, and the app's opening screen | **Identical to the live version** |
| Splash screen | Not changed: a white car on green |
| iOS icons | Not changed. They still show the old A logo |
| Play Store icon and banner | Not changed. The saved icon still has the old A logo, and the saved banner still has the old name "Souq Cars" |
| Browser tab icon | Not added |
| Phase 1 work, server fixes, security, backups and emails | Kept |
| The owner's earlier unfinished work | Kept |
| Production, Railway, DNS and existing data | Not touched during this correction |

## 5. Which logo files are used, and where

| File (in `mobile-app/`) | Use |
| --- | --- |
| `assets/branding/app_icon_source.jpg` | An exact copy of the owner's file: 1,254 × 1,254 px JPG, SHA-256 `9aa7ce2583bb0103592b55413e2d4314631cd4294d16cf07023c4dd250de22ee`. Kept for reference |
| `assets/branding/app_icon.png` | Source for the launcher icon on older phones. The circle is on a transparent background |
| `assets/branding/app_icon_foreground.png` | Source for the adaptive icon (Android 8 and later) |
| `android/.../mipmap-*/ic_launcher.png` (5 densities) | Launcher icon for older phones, 48 to 192 px |
| `android/.../drawable-*/ic_launcher_foreground.png` (5 densities) | Adaptive icon layer, 108 to 432 px |
| `mipmap-anydpi-v26/ic_launcher.xml` and `colors.xml` | **Not changed.** They join that layer with a white background |

The files in `assets/branding/` are not among the images bundled for the app's
screens, so **no screen can show the logo**. The website has no copy of it.

**How the artwork was kept exact**

- The supplied JPG has a blank margin and no transparency. The margin was
  removed along the artwork's real edge, measured in 120 directions, because
  the shape is not a perfect circle.
- Before resizing, **89,023 pixels inside the circle were compared with the
  owner's file, and none were different.**
- The artwork was then made smaller by the same amount in both directions. It
  was never enlarged. The standard Flutter icon tool made the Android sizes.
  Resizing blends neighbouring pixels, as it does for any icon.
- Phones cut adaptive icons into different shapes, but always keep the central
  66 of 108 units. **The whole circle is 65.7 units, so it fits.** At the
  smallest sizes, rounding to whole pixels can add less than one unit. The test
  allows up to 66.8.
- Only the Android icons were made, in a separate copy of the project with iOS
  turned off. Only the 10 images above were copied back.

![The real icon files in common launcher shapes](evidence/logo-correction/icon-shapes.png)

## 6. Proof that both Hero sections are preserved

**Website.** The live and corrected versions were built separately and run in
production mode on isolated local servers, using the same demo data.

| Check | Result |
| --- | --- |
| Website source code and photo | **No differences** from the live version |
| Finished website | **All 33 files are identical** |
| Hero screenshots: phone (375 px) and computer (1280 px), in Arabic and English | **4 of 4 identical** |
| What the Hero contains | The original photo and the name as text. The footer name is text too |
| Sideways scrolling or browser errors | None |

![Website Hero: live version and corrected version](evidence/logo-correction/website-hero.png)

**App.** The same app screens were drawn from both versions in Flutter tests.

| Check | Result |
| --- | --- |
| App screen code, Hero photo and `pubspec.yaml` | **No differences** from the live version |
| Home screen at 412 × 915 and 360 × 640, and the opening screen, in Arabic and English | **6 of 6 images are identical** |
| What the Hero contains | Only the original photo, with the name as text |
| Spare parts button | Fully visible |
| Layout errors | None |

![App home screen: live version and corrected version](evidence/logo-correction/app-hero.png)

**Android.** A **debug-only** test app was installed on an Android 15 emulator.
The emulator was in read-only mode with its internet off, so it could not
contact the live site. This shows the actual icon, splash screen and Hero. It was
not a release build or an AAB, and nothing was uploaded.

![Icon, splash screen and Hero on Android 15](evidence/logo-correction/android-emulator.png)

![Close-ups of the icon on Android 15](evidence/logo-correction/android-icon-closeup.png)

## 7. Splash screen: for the owner's review

**Nothing was changed.** The splash screen has its own image, so the new icon
does not replace it. The Android 15 emulator and a new test confirm this.

| Choice | Notes |
| --- | --- |
| **Keep the white car on green** | **Recommended for now.** It already works, and it is separate from the app icon |
| Option 1: the circle on white | Clear, but the screen changes from white to the app's black opening screen |
| Option 2: the circle on today's green | The two greens are close, so the edge of the circle is hard to see |

These are simple previews, not screenshots of a finished splash screen. If the
owner chooses option 1 or 2, it must be tested on Android 12 and later, and on
older versions.

![Splash screen choices](evidence/logo-correction/splash-options.png)

## 8. Tests and actual results

The code tests, website build, integration checks and Flutter checks ran in a
clean folder on tree `456e7862c3567020ad3b2ad9fb53530f079553ef`. The test app was
built from the same tree. Only documents, reports and screenshots were added or
corrected after that.

| Test | Result | Status |
| --- | --- | --- |
| `npm test` | 240 of 240 | **Pass** |
| `npx tsc --noEmit` | No errors | **Pass** |
| `npm run build`, both versions | Both built, with identical files | **Pass** |
| Integration checks (real server, test database) | 23 of 23 | **Pass** |
| `flutter analyze` | 0 errors, 0 warnings, 37 notes (the same number as before) | **Pass** |
| `flutter test` | 177 passed, 5 skipped, 0 failed. This includes the 6 new tests | **Pass** |
| Website Hero comparison | 4 of 4 identical | **Pass** |
| App screen comparison | 6 of 6 identical | **Pass** |
| Debug build for the emulator | Built and installed | **Pass** |
| Icon used by the test app | `ic_launcher` (the adaptive icon). No copies of the logo are bundled for its screens | **Pass** |
| Android 15 emulator | The icon is correct in the app list and on the home screen. The splash screen and Hero are unchanged | **Pass** |
| Server code compared with the tested version (`576c3bf`) | Identical, so the load test, startup and restore checks were not repeated | **Pass** |
| Real phones, older Android versions and other launchers | Not tested. The shapes in section 5 are previews | **Not run** |

**Failures and corrections during this work**

| Issue | Result |
| --- | --- |
| Two new icon tests failed at first | The icon tool rounds solid areas to 254 out of 255 at some sizes, which cannot be seen. The test now allows only that one step, and all 6 tests pass |
| One error appeared in the emulator's log | A dealer request failed because the internet was off. The app kept running and showed its offline message. The app code is the same as in the live version, so this is an **existing minor issue**. It was not changed |
| Some emulator taps missed their target, and one image was in the wrong language | The steps were repeated. Only the correct images are in this report |

## 9. Remaining issues and owner decisions

None of these block this task.

| Item | Next step |
| --- | --- |
| Small "ASUAQ CARS" text | It is hard to read at normal icon size because the design has a lot of text. The Arabic name is clearer. **The artwork was not changed** |
| White ring around the circle | Expected: the background is white, so every phone can show the whole circle |
| Larger source file | Optional: an original SVG or PDF, or a transparent PNG at least 2,048 pixels wide |
| Splash screen | Keep it, or choose an option from section 7 |
| Android 13's optional one-colour icon | Not made, because it would change the approved colours. Phones use the normal icon or their own effect instead |
| iOS icons, Play Store icon and banner | Decide in Phase 3. **Set `ios: false` before running the icon tool for Android only.** Otherwise it would also replace the iOS icons |
| Real phones | Check the icon in Phase 3. Users will see it only after a new app release |
| Dealer request error without internet | Optional small fix, separate from the logo |

## 10. Confirmation

- **Both Hero sections are preserved.** They are identical to the live version
  in both code and appearance.
- **The circular logo is used only as the external Android app icon.** This
  report, its evidence images and a reference copy of the owner's file also
  show or contain it, but no website page or app screen does.
- **No commit, push, deployment or release was made.** Production settings and
  data were not touched.

**Final status of this task: COMPLETE**
