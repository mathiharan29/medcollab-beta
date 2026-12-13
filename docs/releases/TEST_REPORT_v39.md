# Vocle v39 — test report

App 1.0.0+39 · run 2026-12-13/14 · Windows dev PC (Flutter 3.29.3, Node 22) · local backends only (never production)

| Suite | Command | Result |
|---|---|---|
| App analysis | `flutter analyze` | 0 errors; 1 pre-existing warning in a test file (`profile_edit_test.dart` unused import), none in `lib/` |
| App tests | `flutter test` | **340 / 340 pass** (new: `test/beta_1214_test.dart` 16) |
| Server API suites | `tests/api/run.ps1` (each suite on a fresh local backend) | **all pass** — calls 9/9 (new), beta-1213 12/12, beta-1126 10/10, handoff-voice 11/11, live-user-state ✓, needl-continue 6/6, privacy-views 22/22, voice-features 16/16 |
| Push routing | `node --test tests/api/push-routing.unit.mjs` | 3 / 3 |
| Functional catalog (Sriram, backend-all) | `run-backend.mjs` | **187 / 188** — FR-NDL-10 needs a product decision (unchanged since v38). Rerun on the final code (`840709b`): FR-DM-02 hit a harness port collision (`EADDRINUSE`, SETUP error) and passes on rerun |
| Catalog contracts | `npm run contracts` | 23 / 23 |
| Security offline | manifest, media / data / cloudinary checks + self-tests + transport | **all pass** (manifest 691 cases, media, data, cloudinary self-tests + transport; zero network I/O) |
| Coverage policy | `coverage-policy.mjs <origin/master>` | expected FAIL "new feature requires a newly registered regression testcase" (as in v38): the catalog is frozen until Sriram registers the proposed cases (spec F2); the declaration itself is valid |
| iOS build | GitHub Actions `Vocle iOS build` (macOS) | **pass** — run 49086686393 on `37b2d68` (12-14 merge + call permission text) and again on `5b59718` (device-check fixes) |
| Device (emulator, Android 15, real taps) | release APK install + launch; debug build against the local backend with a scripted second doctor | **pass** — see "Device check" below |

## Build
- `Vocle-v39.apk` — versionCode 39, 113.3 MB, SHA-256 `6B407F9AD5B87C60451FD3E68A9539F974BC01008BBCF9F4695135BD3FCF4EB9` (built from `840709b`).
- Size grew from 66.7 MB (v38): the calling library adds native code for four processor types. A phone-only (arm64) build would be about half the size.
- The first v39 build (before the device-check fixes) was installed and launched on the emulator; the final build adds two small call fixes and was not re-launched.

## Frozen verifiers that caught regressions during the round (fixed, not edited)
- **FR-NDL-37** expected the exact text "Could not load Needls"; the new resilient tab had a longer sentence. Restored the title; the hint moved to a second line.
- **FR-AST-28** expected "Can you open Bala's conversation?" not to be acted on; the new opener stripping made it an open-chat. Openers are now stripped only before message verbs.

## Device check (emulator, real taps, local backend; never production)
| Step | Result |
|---|---|
| Release `Vocle-v39.apk` installs (versionCode 39) and launches to sign-in | ✓ no crash in logcat |
| Incoming voice call with Vocle open | ✓ full-screen call page (caller, "Incoming voice call", Answer / Decline) |
| …found: the ringing notification banner covered the top of the call page | **fixed** — in-app ringtone instead of a banner while Vocle is on screen (verified: ringtone player active, no banner) |
| Answer | ✓ "Connecting…", Mute / Phone / End; the WebRTC offer + ICE candidates reach the caller |
| Caller hangs up | ✓ call page closes, chat line written |
| Home pressed while ringing | ✓ ringing notification with Answer / Decline takes over |
| Decline from the notification | ✓ chat shows "📞 Voice call · declined" |
| Outgoing call from the chat header (📞 / 🎥 buttons present) | ✓ "Ringing…"; no answer → "📞 Missed voice call" after 45 s |
| …found: a caller killed mid-call left both doctors "busy" until a server restart | **fixed** — server ends a call when a participant has no connection for 20 s (`calls.test.mjs` 14.9) |
| Vocle frozen in the background (Android stops it within seconds) | rings only through the FCM push — **not testable locally** (no Firebase on the local backend); production sends the high-priority `call_incoming` push |
## Not verified this round
- A real two-phone voice / video call (media path, NAT / TURN, earpiece / Bluetooth routing, full-screen ringing on a locked phone). The signalling is covered end to end by `calls.test.mjs`, and the UI by widget tests. A two-device check is recommended before announcing calls.
- Calls between mobile networks without a TURN relay (not configured yet) are expected to fail for some carriers.
- Group / Needl notification arrival on a real phone (the logic is unit-tested).
