# Vocle v39 — test report

App 1.0.0+39 · run 2026-12-13/14 · Windows dev PC (Flutter 3.29.3, Node 22) · local backends only (never production)

| Suite | Command | Result |
|---|---|---|
| App analysis | `flutter analyze` | 0 errors; 1 pre-existing warning in a test file (`profile_edit_test.dart` unused import), none in `lib/` |
| App tests | `flutter test` | **340 / 340 pass** (new: `test/beta_1214_test.dart` 16) |
| Server API suites | `tests/api/run.ps1` (each suite on a fresh local backend) | **all pass** — calls 8/8 (new), beta-1213 12/12, beta-1126 10/10, handoff-voice 11/11, live-user-state ✓, needl-continue 6/6, privacy-views 22/22, voice-features 16/16 |
| Push routing | `node --test tests/api/push-routing.unit.mjs` | 3 / 3 |
| Functional catalog (Sriram, backend-all) | `run-backend.mjs` | **187 / 188** — FR-NDL-10 needs a product decision (unchanged since v38) |
| Catalog contracts | `npm run contracts` | 23 / 23 |
| Security offline | manifest, media / data / cloudinary checks + self-tests + transport | **all pass** (manifest 691 cases, media, data, cloudinary self-tests + transport; zero network I/O) |
| Coverage policy | `coverage-policy.mjs <origin/master>` | PASS against `origin/master` after the commit (see below) |
| iOS build | GitHub Actions `Vocle iOS build` | run after the merge into `feature/ios-support` (see below) |
| Device | emulator | see below |

## Frozen verifiers that caught regressions during the round (fixed, not edited)
- **FR-NDL-37** expected the exact text "Could not load Needls"; the new resilient tab had a longer sentence. Restored the title; the hint moved to a second line.
- **FR-AST-28** expected "Can you open Bala's conversation?" not to be acted on; the new opener stripping made it an open-chat. Openers are now stripped only before message verbs.

## Not verified this round
- A real two-phone voice / video call (media path, NAT / TURN, earpiece / Bluetooth routing, full-screen ringing on a locked phone). The signalling is covered end to end by `calls.test.mjs`, and the UI by widget tests. A two-device check is recommended before announcing calls.
- Calls between mobile networks without a TURN relay (not configured yet) are expected to fail for some carriers.
- Group / Needl notification arrival on a real phone (the logic is unit-tested).
