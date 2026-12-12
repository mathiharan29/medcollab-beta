# Vocle v38 — test report

App 1.0.0+38 · run 2026-12-13 · Windows dev PC (Flutter 3.29.3, Node 22) · local backends only (never production)

| Suite | Command | Result |
|---|---|---|
| App analysis | `flutter analyze` | 0 errors, 0 warnings |
| App tests | `flutter test` | **324 / 324 pass** (new: `test/beta_1213_test.dart` 9; reaction-sheet guard test made deterministic) |
| Server API suites | `tests/api/run.ps1` | **all pass** — beta-1213 12/12 (new), beta-1126 10/10, handoff-voice 11/11, live-user-state ✓, needl-continue 6/6, privacy-views 22/22, voice-features 16/16 |
| Push routing | `node --test tests/api/push-routing.unit.mjs` | 3 / 3 |
| Functional catalog (Sriram, backend-all) | `run-backend.mjs` | **187 / 188** — 183 pass in the full run; FR-SUP-01..03 errored at backend start-up (CPU contention) and pass on rerun; FR-REQ-03 updated for product decision #16 (empty request note → default "Hi …" note) and passes; **FR-NDL-10 needs a product decision** (unchanged) |
| Catalog contracts | `npm run contracts` | 23 / 23 |
| Catalog validator | `validate-catalog.mjs` | FAIL (since v36): frozen-row hash; re-baseline is Sriram's call (spec F1) |
| Security offline | manifest, media check/self-test, data check/self-test, cloudinary check/self-test/transport | **all pass** — media self-test had failed since v37 (call shape of the storage counter changed); fixed in v38 |
| Coverage policy | `coverage-policy.mjs <origin/master>` | see commit — expected FAIL on "new feature requires a newly registered testcase" until Sriram registers the proposed cases (catalog frozen, spec F2) |
| iOS build | GitHub Actions `Vocle iOS build` (macOS 15) | v37 branch run passed (analyze, pods, unsigned iPhone build, Simulator build); v38 merge re-runs it |
| Device (emulator, real touches) | `ui1213.ps1` | **Not completed** — the emulator's System UI stopped responding (PC memory); UI items 1, 2, 4, 5, 10, 12–16 are covered by widget / API tests only |
| Latency | `latency-profile.mjs` + `/health` from India | server in Singapore: phone → server ~61 ms (was 247 ms) |

## Not verified on a device this round
Notification shade after reading (needs a real phone with data off/on), voice "Played" end to end between two phones, multilingual transcription (needs Android 14 + language packs), group photo upload flow, pin long-press. Recommended for the beta testers' checklist.
