# AGENTS.md — how every change to Vocle is built, tested, versioned and released

Applies to **every** coding agent and human working in this repository (Claude Code, Cursor, Codex, others). Read this before changing code. `CLAUDE.md` holds project context; this file holds the **process**. Keep it current: when the process changes, change this file in the same commit.

---

## 1. Release sequence (do these in order, every round)

| # | Step | Output / where |
|---|---|---|
| 1 | **Pull first.** `git fetch --all`; check `origin/master`, open PRs and Sriram's `testing/*` branches for new verifiers before editing. | — |
| 2 | **Reproduce / measure before fixing.** Logs (`railway logs`), a failing test, or a measurement (`medcollab-backend/tests/perf/latency-profile.mjs`). | finding notes |
| 3 | **Fix** (smallest correct change; keep the API envelope `{success, message, data}`). | code |
| 4 | **Test what you changed** — add/extend tests (see §3) and run **all** suites in §3. A failing check is fixed or reported, never skipped silently. | test output |
| 5 | **Bump the version** in `medcollab-app/pubspec.yaml` (`1.0.0+N` → `+N+1`, one build number per shipped round). | pubspec |
| 6 | **Write the round's docs** (§4): fix checklist, release notes, test report, `CHANGELOG.md` entry, verifier-spec version if contracts changed, coverage declaration. | docs |
| 7 | **Commit** with the repo-local identity (never change git config): `git -c user.name="…" -c user.email="…" commit` — one commit per round, message `type: beta round MM-DD — summary (app 1.0.0+N)`. | commit |
| 8 | **Deploy the server**: push to GitHub `master` (Railway auto-deploys `medcollab-backend`). Wait for `/health` → `"version":"<short sha>"`, `"database":"connected"`. | live server |
| 9 | **Build the APK** `flutter build apk --release --dart-define-from-file=scripts/dart-defines.release.json` → copy to `Vocle-v<N>.apk` at repo root; record size + SHA-256; install and launch once. | APK |
| 10 | **iOS** (branch `feature/ios-support` until merged): merge the round into it and push; the `Vocle iOS build` workflow must pass. | CI run |
| 11 | **Report** to the user: what changed, test results, what is NOT verified, actions needed from them. Publish the round report page when asked. | report |

Never: test against production data, change Railway infrastructure (region, replicas, variables) or delete anything without the user's explicit go-ahead, print or commit secrets, use someone's password to sign in to a service.

---

## 2. Versioning

- **App:** `1.0.0+N` in `medcollab-app/pubspec.yaml`; `N` = build number, +1 per shipped round. Release name **v<N>** (e.g. v38). APK file `Vocle-v<N>.apk`.
- **Server:** identified by the git short SHA shown in `GET /health`. Note it in the release notes.
- **Verifier spec** (`docs/qa/VOCLE_VERIFIER_SPEC.md`): semver — MAJOR = a contract verifiers assert changed/removed, MINOR = new behaviour / proposed cases, PATCH = wording. Add a changelog row; never rewrite history.
- **`CHANGELOG.md`** (repo root): newest first, one section per release, links to that round's docs.

---

## 3. Tests (all must run before a release)

| Suite | Command | Notes |
|---|---|---|
| App analysis | `cd medcollab-app && flutter analyze` | 0 errors, 0 warnings in `lib/` |
| App tests | `cd medcollab-app && flutter test` | Flutter **3.29.3** (`C:\Users\user\dev-sdks\flutter-3.29.3`), not the newer default |
| Server API suites | `powershell -File medcollab-backend/tests/api/run.ps1` | each suite gets its own local backend + in-memory MongoDB |
| Push routing | `node --test medcollab-backend/tests/api/push-routing.unit.mjs` | |
| Functional catalog (Sriram) | `node tests/functional-regression/scripts/run-backend.mjs` with `VOCLE_TARGET_DIR`, `VOCLE_OUTPUT_DIR`, `VOCLE_SCOPE=backend-all`, `MONGOMS_DOWNLOAD_DIR`, `TZ=UTC` | git must be on PATH |
| Catalog contracts | `cd tests/functional-regression && npm run contracts` | |
| Coverage policy | `node tests/developer-workflow/coverage-policy.mjs $(git rev-parse origin/master)` | needs `.github/regression-coverage.json` for app/server changes |
| Security (offline) | `cd medcollab-backend && node scripts/security-manifest-check.js`, `security-media/{check,self-test}.js`, `security-data/{check,self-test}.js`, `security-cloudinary/{check,self-test,transport-test}.js` | Docker/Python/test-cloud parts run in GitHub CI |
| Device | emulator journey (`medcollab-app/integration_test/…`) or real-touch adb script for UI changes | say so when not run |
| Latency (when speed matters) | `PERF_DELAYS=115,30 node medcollab-backend/tests/perf/latency-profile.mjs` | add `PERF_TRACE=/messages` for a timeline |

Name new tests after the round and item (`beta_1213_test.dart`, `beta-1213.test.mjs`) and say in the test what bug it guards.

---

## 4. Docs every round

| File | Content |
|---|---|
| `docs/FIX_CHECKLIST_<date>.md` | per item: report → cause → fix (engineering) |
| `docs/releases/RELEASE_NOTES_v<N>.md` | plain-language notes for doctors / testers |
| `docs/releases/TEST_REPORT_v<N>.md` | every suite in §3 with counts, what was not run and why |
| `CHANGELOG.md` | one entry per release, newest first |
| `docs/qa/VOCLE_VERIFIER_SPEC.md` | new version when behaviour verifiers assert changed |
| `.github/regression-coverage.json` | coverage declaration for the round's app/server changes |

---

## 5. Sriram's verifiers (QA ownership)

Sriram owns `tests/functional-regression` (catalog, baseline, contracts), `medcollab-backend/scripts/security-*`, `tests/performance`, and the `vocle-*` workflows.

- The catalog is **frozen** (counts and a SHA-256 of the original rows are pinned). Do **not** add/remove rows or change pinned hashes/counts — propose new cases in the verifier spec and tag tests `proposed XXX-NN`.
- If a product decision changes an existing expectation, report the exact field diff and the new hash to Sriram; he re-baselines.
- Security case **VOCLE-811**: authentication reads live account state on every request — never cache users/auth in process.

---

## 6. Environment notes (Windows dev PC)

- Flutter 3.29.3: `C:\Users\user\dev-sdks\flutter-3.29.3\flutter\bin`; Node 22: `C:\Users\user\dev-sdks\node-v22.23.3-win-x64`; git: `C:\Users\user\dev-sdks\flutter\bin\mingit\cmd` (2.15 — too old for `git branch --show-current`).
- Railway CLI: `C:\Users\user\dev-sdks\node-v22.23.3-win-x64\railway.cmd` (logged in; project `medcollab-beta`, service `medcollab`, region Southeast Asia).
- PowerShell 5.1: `Get-Content` reads BOM-less UTF-8 as ANSI (fake mojibake) — compare text with node. `R` is an alias of `Invoke-History`; don't name helpers `R`.
- The PC has limited memory: don't run the emulator, a Gradle build and the catalog at the same time.
