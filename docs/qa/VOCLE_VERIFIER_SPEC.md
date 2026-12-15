# Vocle Verifier & Test Specification

| | |
|---|---|
| **Version** | **1.4.0** |
| **Date** | 2026-12-14 |
| **For** | Sriram (QA / verifiers) |
| **From** | Sanjay (app + server), beta round 12-12 |
| **Applies to** | `master` after the 12-14 commit (app 1.0.0+39) and the iOS branch `feature/ios-support` |
| **Status** | Draft for review — Sriram owns the verifiers, the catalog baseline and the decision ledger |

## Versioning of this document

Semantic versioning, one entry per change in the [Changelog](#changelog):

- **MAJOR** — a contract the verifiers assert changes or disappears (an endpoint, a response field, a frozen catalog row, an expected behaviour).
- **MINOR** — new behaviour or new proposed cases; existing assertions stay valid.
- **PATCH** — wording, run instructions, typo fixes.

Keep this file in `docs/qa/`; never rewrite history — add a version, describe what changed and why.

---

## 1. Run instructions (as verified on 2026-12-12)

### 1.1 Prerequisites

| Tool | Version | Why / note |
|---|---|---|
| Node.js | 22.20 – 24 | all JS suites (`engines` in `tests/performance`) |
| git | **≥ 2.22** | `validate-foundation.mjs` uses `git branch --show-current` (Flutter's bundled MinGit 2.15 fails) |
| Python | 3.11+ (real interpreter) | `tests/developer-workflow` unittest, `scripts/test_vocle.py`, reporting test #37, security-environment pytest. On Windows the `python` command may be the Microsoft Store stub — install Python or use `py -3` |
| Flutter | **3.29.3** | app tests; newer Flutter (3.47) breaks the build/tests |
| MongoDB binaries | cached by `mongodb-memory-server` | set `MONGOMS_DOWNLOAD_DIR` to reuse the cache |
| Docker (Linux) | any | `vocle-data-security` runs MongoDB + runner in `--network none` containers |
| Android emulator / device | API 34–35 | device journeys, digital audio |
| macOS + Xcode 16 | — | iOS build (branch `feature/ios-support`, CI workflow `vocle-ios-build.yml`) |

### 1.2 Commands

| Suite | Command (from repo root unless noted) | 2026-12-12 result |
|---|---|---|
| Functional catalog — validate | `node tests/functional-regression/scripts/validate-catalog.mjs` | **FAIL** — "Original 187 catalog rows changed" (see F1). Everything else in the catalog passes |
| Functional catalog — contracts | `cd tests/functional-regression && npm run contracts` | 23/23 pass |
| Functional catalog — backend | `VOCLE_TARGET_DIR=<repo> VOCLE_OUTPUT_DIR=<out> VOCLE_SCOPE=backend-all MONGOMS_DOWNLOAD_DIR=<cache> TZ=UTC node tests/functional-regression/scripts/run-backend.mjs` | see the v37 report (FR-NDL-10 needs a product decision, unchanged) |
| One module / case | `VOCLE_RUN_ID=<24 chars> VOCLE_CASE_IDS=FR-AUTH-07 node suites/auth.mjs` (in `tests/functional-regression`) | used for re-runs |
| Flutter functional + unit | `cd medcollab-app && flutter test` | 315/315 |
| API suites (local backend per suite) | `powershell -File medcollab-backend/tests/api/run.ps1` | all pass (6 suites incl. new `live-user-state`) |
| Push routing unit | `node --test medcollab-backend/tests/api/push-routing.unit.mjs` | 3/3 |
| Security — manifest | `cd medcollab-backend && node scripts/security-manifest-check.js` | pass (691 cases, 626 unchanged, 65 appended) |
| Security — media | `node scripts/security-media/check.js && node scripts/security-media/self-test.js` | pass |
| Security — data (offline parts) | `node scripts/security-data/check.js && node scripts/security-data/self-test.js` | pass; full run needs Docker (§1.1) |
| Security — Cloudinary | `node scripts/security-cloudinary/{check,self-test,transport-test}.js` | pass (transport-test crashed before the fix, F4); `guard.js` needs the dedicated test cloud — correctly refuses without it |
| Reporting | `node --test tests/reporting/report.test.mjs tests/reporting/workflow-adapters.test.mjs` | 36/37 — #37 needs a real Python (F5) |
| Coverage policy | `node tests/developer-workflow/coverage-policy.mjs $(git rev-parse <base>)` | needs the **full 40-char SHA** (F6); requires `.github/regression-coverage.json` for app changes (added) |
| Performance (PR #2, phase 01) | `cd tests/performance && npm ci && npm run validate:static` | harness: pass. foundation: pass on its own branch with git ≥ 2.22; stale vs master (F3) |
| Latency profile (new) | `cd medcollab-backend && PERF_DELAYS=115,30 node tests/perf/latency-profile.mjs` (add `PERF_TRACE=/messages` for a per-command timeline) | numbers in `docs/FIX_CHECKLIST_2026-12-12.md` |

---

## 2. Findings and actions

| # | Finding | Severity | Owner / action |
|---|---|---|---|
| **F1** | `validate-catalog` has failed on `master` since `459c7a7` (beta 11-26): the frozen hash of the original 187 rows changed. Only **4 fields in 3 rows** differ, all approved product decisions: `FR-SOC-01.actions/expected` (several emojis per user), `FR-NOT-01.expected` (push still sent while viewing), `FR-LINK-01.expected` (forward = server-side copy). No other row changed (checked byte-for-byte in UTF-8). | High (CI red) | **Sriram**: review the 3 rows; if accepted, set `contracts/catalog-baseline.json` `casesSha256` to `66cc84c953226358826983599b9ff1778aadcd7ba3001aa9a565c185ee8bf81a` and record the re-baseline in `contracts/decisions.md`. (Changing a verifier's pinned baseline is the verifier owner's call, so this was not done by the app side.) |
| **F2** | The catalog size (313) and derived counts are hard-coded in ~10 places: `validate-catalog.mjs`, `ci-contracts.mjs`, `feature-registry.json`, `workflow.test.mjs`, `migration.test.mjs`, `report.test.mjs`, `vocle-functional-regression.yml`, `FEATURE-REGRESSION*.md`, `tests/reporting/README.md`. Adding one case means editing all of them, so new behaviour cannot be registered by the app side without touching frozen verifier files. | Medium | **Sriram**: derive counts from `catalog.json` + one manifest (`expectedCounts.json`) and keep the hash freeze only for rows that must never change. Then the coverage policy's "newly registered testcase" path becomes usable. |
| **F3** | Performance suite (PR #2, `testing/vocle-performance-scale`) is pinned to source `4c01dc2` (26 Oct): **33 of its 62 pinned source files changed** on master (messages, handoffs, notifications, socket, users, spaces, channels, media, workflows, lockfiles). `validate-foundation.mjs` also asserts the branch name `testing/vocle-performance-scale` and uses `git branch --show-current` (git ≥ 2.22). | Medium | **Sriram**: re-snapshot sources/route map against current master before phase 02; use `git rev-parse --abbrev-ref HEAD` (works on old git) and accept the merge target branch. The new `latency-profile.mjs` gives baseline numbers for the thresholds marked `BASELINE_REQUIRED`. |
| **F4** | `security-cloudinary/transport-test.js` passed all 79 checks and then **crashed the process**: an un-awaited `User.findByIdAndUpdate(...).exec()` in the media controller failed with no DB. Same pattern in 4 more places; on the server an unhandled rejection shut it down with **exit 0**, which Railway's `ON_FAILURE` policy does not restart. | High (app bug) | **Fixed** (app side): `utils/background.js`, fault exit code 1, restart retries 10. Suggest a verifier: kill the DB mid-request and assert the API process stays up. |
| **F5** | Reporting test #37 and the developer-QA / security-environment checks call `python`; on Windows that can be the Store stub, failing with "Python was not found". | Low | **Sriram**: resolve the interpreter via `VOCLE_PYTHON` env or `py -3` on win32; skip with an explicit `BLOCKED` (not `FAIL`) when absent. |
| **F6** | `coverage-policy.mjs <sha>` rejects a short SHA with "Exact base SHA required". | Low | Accept any ref and resolve with `git rev-parse`, or print the hint. |
| **F7** | `VOCLE-811` ("HTTP authentication consults live user state") caught a proposed speed change: an in-process user cache would have kept a deactivated account working for up to 30 s, because the case deactivates from **another process**. The cache was dropped. | Info (good catch) | Keep VOCLE-811 exactly as is. Proposed functional twin: `FR-AUTH-08` (§3). |
| **F8** | `lastSeenAt` is now written at most **once per minute** per user (was every API call). | Info | Any verifier asserting `lastSeenAt` moves on every request must allow 60 s granularity. Presence (online/offline) is unchanged (socket based). |

---

## 3. Proposed new catalog cases (ready to register)

These behaviours are implemented and tested on the app side under the labels shown. They are **not** in `catalog.json` because of F2. Register them with real IDs when F2 is resolved; rename the labels in the listed tests at the same time.

| Proposed ID | Title and actions | Expected result | Tier/priority | Implemented in |
|---|---|---|---|---|
| FR-AUTH-08 | Several calls as B; deactivate B through admin; call again; reactivate; edit profile and read back | 401 "deactivated" on the very next call; reactivation and edits visible immediately; never a cached account | B/P0 | `medcollab-backend/tests/api/live-user-state.test.mjs` (cross-process DB write — VOCLE-811 shape); suite code below |
| FR-NAV-06 | One long swipe from a middle inner tab; swipe back; deliberate swipe from the first/last inner tab | A swipe stops at the next inner option, never runs on into the next main page; only a swipe that **starts** on the first/last option (≥ 56 px pull) moves to the neighbouring main page | F/P1 | `medcollab-app/test/functional_regression/tab_history_test.dart` ("proposed NAV-06") — fails on the pre-12-12 shell |
| FR-NAV-07 | Access token within 30 s of expiry / expired; hosting edge answers 404 "Application not found" | Login renewed before the request (no 401 round trip); edge/fallback responses show "Vocle server is unavailable right now. Please try again in a few minutes." | F/P1 | `medcollab-app/test/beta_1212_test.dart` ("proposed NAV-07") |
| FR-NOT-07 | Alerts: tap each filter pill; swipe left/right on the list; Home and Alerts open together | One swipeable page per filter synced with the pills; pills one fixed height with centred labels; first page shared by Home and Alerts (one request) | F/P1 | `beta_1212_test.dart` ("proposed NOT-07") |
| FR-PRO-06 | Appearance: choose each colour theme, then Vocle teal | Accent tokens used by screens follow the palette; teal restores the original colours | F/P2 | `beta_1212_test.dart` ("proposed PRO-06") |

`FR-AUTH-08` for `suites/auth.mjs` (uses the existing `restartBackend` pattern from `suites/admin.mjs`):

```js
{
  id: 'FR-AUTH-08', module: 'AUTH',
  run: async ({ identity, request, restartBackend }) => {
    const admin = await identity('A');
    const doctor = await identity('B');
    await restartBackend({ ADMIN_USER_IDS: admin.userId });
    for (let i = 0; i < 3; i++) assert.equal((await request('/api/users/me', { token: doctor.token })).data.user._id, doctor.userId);
    await request(`/api/admin/users/${doctor.userId}/deactivate`, { method: 'PUT', token: admin.token, body: { active: false } });
    const blocked = await request('/api/users/me', { token: doctor.token, expectedStatus: 401 });
    assert.match(blocked.payload.message, /deactivated/i);
    await request(`/api/admin/users/${doctor.userId}/deactivate`, { method: 'PUT', token: admin.token, body: { active: true } });
    assert.equal((await request('/api/users/me', { token: doctor.token })).data.user._id, doctor.userId);
    await request('/api/users/me', { method: 'PUT', token: doctor.token, body: { bio: 'Night shift ICU' } });
    assert.equal((await request('/api/users/me', { token: doctor.token })).data.user.bio, 'Night shift ICU');
  },
}
```
(Verified passing through `runModule` on 2026-12-12 before it was taken back out of the frozen suite.)

---

## 4. Contracts changed in round 12-12 (what verifiers should now expect)

### Server (no API shape changed; envelope `{ success, message, data }` unchanged)
- `protect` runs once per request even when nested routers both apply it (`req.authenticatedToken`).
- `GET /api/users/me` returns the account read by `protect` in the same request (no second read).
- Message fetch/send, DM list, group list and chat info run independent DB work in parallel; response bodies are identical (all API suites + catalog unchanged).
- `lastSeenAt`: ≤ 1 write per minute per user (F8).
- Background writes never crash the process; a fatal fault exits **1**; Railway restart retries **10**.
- Region: the API service runs in Railway **southeast-asia** (Singapore) — latency budgets below.

### App (Flutter)
| Behaviour | Stable keys / text for tests |
|---|---|
| Alerts filters are pages | `Key('alerts-filter-pages')` (PageView), pills `Key('alerts-filter-<all|mentions|channels|handoffs>')` |
| Mark all read | `Key('alerts-mark-all-read')` |
| Server down | text `Vocle server is unavailable right now. Please try again in a few minutes.` |
| Swipe edge rule | first/last inner option + ≥ 56 px pull; mid-tab swipes never leave the page |
| Colour theme | `AppColors.primary/tealPrimary/tealDark/tealTint` follow `ThemePalette`; default teal = `AppColorsLight.tealPrimary/tealDark` |
| Login renewal | access token renewed when `exp` is within 30 s, before the request |
| Background prefetch | ≤ 2 concurrent `GET …/messages` prefetches, first one ≥ 1.2 s after the hub asks |

### Suggested latency budgets (server time, Singapore ↔ Mumbai, M0)
Open chat ≤ 450 ms, send ≤ 450 ms, DM list ≤ 350 ms, groups ≤ 400 ms, Alerts ≤ 350 ms (p50, local profile with 30 ms one-way delay: 0.36 / 0.34 / 0.26 / 0.31 / 0.26 s). Re-measure on hosted runs before making them gates.

---

## 5. iOS (branch `feature/ios-support`)

Same Dart code; iOS project configured (permissions, background modes, push entitlement, speech bridge in Swift). CI: `.github/workflows/vocle-ios-build.yml` builds `flutter build ios --no-codesign` on macOS. What to verify on an iPhone/simulator once signing is set up: sign-in (MSG91 widget), chats, photos/camera/gallery, voice notes (record/play), Needl Voice (speech recognition permission), push notifications (APNs via FCM), deep links. Pending prerequisites are listed in the branch's `docs/IOS_SETUP.md`.

---

## 6. Round 12-13 additions (v1.1.0)

### New / changed server contracts (envelope unchanged)
| Area | Contract | Tested in |
|---|---|---|
| Voice played | `POST /api/channels/:channelId/messages/:id/played` → `{playedBy:[{userId, playedAt}]}`; idempotent; sender's own play not recorded (200); non-member 403; non-audio 400; read-receipts-off → 200 without recording; DM play also adds a `readBy` entry; emits `message_updated {messageId, playedBy}` | `medcollab-backend/tests/api/beta-1213.test.mjs` 13.1–13.3 |
| Message model | `playedBy` (absent until someone plays) | same |
| Message requests | empty `introMessage` → server writes `Hi, I'm <title name>[ from <institution>]. I'd like to connect on Vocle.` (≤ 280) | 16.1–16.2 — **may affect any verifier that asserts an empty note** |
| Needl photo | `PUT /api/channels/:id {avatarUrl}` for a Needl (3+ members) by any member; `null`/`''` removes; only Vocle-stored media (`isTrustedMediaUrl`); 1:1 DM → 400; non-member → 403; activity line "changed/removed the group photo"; `avatarUrl` on channel payloads | 12.1–12.2 |
| Community photo | `PUT /api/spaces/:id {avatarUrl}` admins only (403 otherwise), untrusted URL → 400 (was stored unchecked) | 14.1 |
| Pins | `PUT /api/users/me/pins {targetId, pinned}` → `{pinnedChats}`; channel the caller can access or space they belong to; max 10 (400); invalid id 400; foreign 403; `GET /api/users/me` returns `pinnedChats` newest first | 15.1–15.2 |
| Thread mentions | `POST …/messages/:id/reply` with `mentions` stores them and sends mention notifications (unchanged server path; the app now sends them) | 13.4 |
| Support | bug/feature/feedback → 201 + `ticketId`; optional email alert when `RESEND_API_KEY` + `SUPPORT_EMAIL_TO` are set (never blocks, no phone number in the mail) | 7.1 |
| Assistant | default model `claude-haiku-5-5` (`ASSISTANT_MODEL` overrides); server-side refusal fallback only for models that support it; prompt handles mixed-language speech | — (needs a key) |

### App behaviours (stable keys)
| Behaviour | Keys / text |
|---|---|
| Played mic on own voice note | `Key('voice-played-<messageId>')`, text " Played" |
| Multi-emoji picker | `Key('emoji-<emoji>')`, `Key('emoji-done')`, "N picked" |
| Request note pre-filled | `Key('request-note')` |
| Pin sheet | `Key('pin-toggle')` ("Pin to top" / "Unpin") on long-press of a DM / Needl / community / channel row |
| Group photo | `Key('needl-change-photo')`, `Key('space-photo')`, `Key('group-photo-gallery|camera|remove')` |
| DM tab resilience | `Key('dm-stale-bar')`, `Key('dm-retry')` |
| Languages | `Key('speech-languages-row')`, `Key('speech-lang-<tag>')`, `Key('speech-lang-save')` |
| Needl member tap | `Key('needl-member-<userId>')` opens the profile card on top |

### Proposed new catalog cases (for registration with the v1.0.0 ones)
FR-VCE-17 voice played receipt · FR-REQ-07 default request note · FR-NDL-56 Needl photo · FR-SPC-07 community photo admin-only + trusted URL · FR-HOME-04 pinned chats · FR-THR-06 thread @mention · FR-NOT-08 shade history pruned after read · FR-SUP-05 support alert email (config-gated).

## 7. Round 12-14 additions (v1.2.0)

### New server contracts (envelope unchanged)
| Area | Contract | Tested in |
|---|---|---|
| Calls: socket (all acked `{ok:true,…}` or `{ok:false, code, message}`) | `call:invite {channelId, kind: audio\|video}` → `{ok, callId, ringMs}`; only a **1:1 direct chat**: not a member → `forbidden` (community / group channels keep no member list, so they answer `forbidden` too), Needl (3+ people) → `unsupported`, deactivated callee → `unavailable`, blocked pair → `forbidden`, bad kind / id → `bad_request`, either side already in a call → `busy` / `busy_self` (a busy callee also gets a missed-call line). `call:accept`, `call:decline`, `call:cancel`, `call:end {callId[, reason:'failed']}`, `call:signal {callId, data}` (≤ 64 KB, relayed only to the other participant). Live user lookup on every action except `signal` (VOCLE-811). | `medcollab-backend/tests/api/calls.test.mjs` 14.1–14.6 |
| Calls: events to clients | `call:incoming {callId, channelId, callerId, calleeId, kind, status, from:{id,name,avatarUrl}, ringMs}`, `call:accepted`, `call:answered_elsewhere` (callee's other devices), `call:signal {callId, from, data}`, `call:ended {callId, …, reason: declined\|no_answer\|cancelled\|hangup\|failed\|busy, durationSec}` | 14.1–14.6 |
| Calls: outcome | ring time 45 s (`CALL_RING_MS`) → `missed`; caller cancel while ringing → `missed`; callee decline → `declined`; a system message in the chat ("📞 Voice call · m:ss", "🎥 Video call · declined", "📞 Missed voice call"); a `missed_call` notification to the callee | 14.3–14.5 |
| Calls: pushes (data-only, Android priority high, TTL = ring time) | `call_incoming {callId, channelId, kind, callerId, callerName, callerAvatarUrl, title, body, expiresAt}`; `call_cancelled {callId}` when a never-answered call stops ringing | 14.3 (sent through the push mock) |
| Calls: REST | `GET /api/calls/ice-servers` → `{iceServers}` (STUN; TURN when `CLOUDFLARE_TURN_*` or `TURN_*` are set) — signed-in only (401); `GET /api/calls/:id` → participants only; `POST /api/calls/:id/decline` (decline from the notification) | 14.7 |
| Crash reports | `POST /api/support/crash {message, stack?, screen?, appVersion?, platform?}` (signed in; 400 without message) → `{id, count}`; one document per user + error fingerprint + day (count incremented), message ≤ 500, stack ≤ 4000 chars, kept 30 days; contains no message content | 14.8 |

### App behaviours (stable keys)
| Behaviour | Keys / text |
|---|---|
| Call buttons in a 1:1 chat header (not Needl / group / self) | `Key('call-voice')`, `Key('call-video')` |
| Call screen | `Key('call-peer-name')`, `Key('call-status')` ("Calling…", "Ringing…", "Incoming voice call", "Connecting…", "m:ss", end reason), `Key('call-answer')`, `Key('call-decline')`, `Key('call-mute')`, `Key('call-speaker')`, `Key('call-camera')`, `Key('call-flip')`, `Key('call-hangup')`; back is blocked while the call is live |
| Ringing notification | Android channel `calls` (max importance, ringtone, full-screen), actions `call_accept` / `call_decline`; lock-screen display only while a call is live (never permanently) |
| Group / Needl tabs | first-load error text **"Could not load groups"** / **"Could not load Needls"** (FR-NDL-37), `Key('groups-retry')` / `Key('needls-retry')`, stale bar `Key('groups-stale-bar')` / `Key('needls-stale-bar')`; one automatic retry after 2 s |
| Group → subgroups page | load failure shows an error + `Key('subgroups-retry')`, never "No subgroups yet" |
| Assistant | an unmatched name gives `ClarifyAction(unmatched: true, choices: [] (FR-AST-16 unchanged), suggestions: up to 3 similar-sounding colleagues)`, chips `Key('voicebot-suggest-<id>')`, never auto-picked. Greeting / "can you" openers are stripped **only** before message verbs (send/say/tell/message/text/give/pass on/inform/let); "Can you open Bala's conversation?" is still not acted on (FR-AST-28). Non-action fallback: "I can't answer general or medical questions yet — only app actions." |
| Notification shade | a conversation whose newest line is < 2 min old is never pruned by the unread sync; "Mark all read" clears everything |
| Network | GET requests retry dropped connections (closed / reset / socket errors) up to 3× (700 ms base); connect timeout 12 s; a network error during token refresh never signs out |
| Crash reporting | uncaught Flutter / platform errors are sent once per distinct error (max 20 per session) with screen path and app version; release builds show a friendly error panel instead of a red / grey screen |

### Added in v1.3.0 (device check on the emulator, same round)
| Area | Contract | Tested in |
|---|---|---|
| Dropped participant | a participant with **no connection left for `CALL_DISCONNECT_GRACE_MS` (default 20 s)** ends their live call: active → `call:ended` reason `failed` (status `ended`); caller while ringing → `missed` / `cancelled`. A **callee** offline while it rings is left ringing (the push wakes the phone; the ring timeout still ends it). Before this, a killed app left both doctors "busy" until a restart. | `calls.test.mjs` 14.9 |
| In-app ringing | Vocle on screen: the phone's ringtone (native `vocle/call_window` `ring`; respects silent / vibrate) and no notification banner over the call screen. Vocle leaves the screen while ringing → ringtone stops and the ringing notification takes over. | device check |

### Proposed new catalog cases
FR-CALL-01 voice call ring → answer → end (duration line) · FR-CALL-02 video call (camera toggles) · FR-CALL-03 decline / no answer → missed-call line + notification · FR-CALL-04 group / Needl / blocked → refused · FR-CALL-05 busy · FR-CALL-06 answered on another device stops ringing · FR-CALL-07 ICE servers signed-in only · FR-CALL-08 dropped participant ends the call, offline callee keeps ringing · FR-SUP-06 crash report deduplicated + size-capped · FR-AST-31 greeting / split-name phrasing · FR-AST-32 suggestions never auto-picked · FR-NOT-09 fresh group notification survives unread sync · FR-SPC-08 subgroups load failure shows Retry.

### Not verifiable offline
A real two-phone call (media, NAT traversal, TURN), full-screen ringing on a locked phone, and Bluetooth / earpiece routing need two physical devices. Without a TURN relay, calls between some mobile networks will not connect (by design of WebRTC).

---

## 8. Registered v39 cases

FR-AST-43 covers message openers and split names. FR-AST-44 covers explicit choice and confirmation for a similar-sounding name. These IDs supersede the proposals numbered FR-AST-31 and FR-AST-32 in §7. The existing FR-AST-31 and FR-AST-32 live-audio journeys keep their assignments. FR-NAV-07 covers proactive renewal independently from the recovery checks in FR-NAV-02. Hosting fallback coverage stays with FR-RUN-03.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.4.0 | 2026-12-14 | Register FR-AST-43, FR-AST-44 and FR-NAV-07. Preserve the existing live-audio IDs. |
| 1.3.0 | 2026-12-14 | Device check (emulator) findings: a dropped participant ends a live call after a reconnect grace (`CALL_DISCONNECT_GRACE_MS`), an offline callee keeps ringing; in-app ringing without a banner; proposed FR-CALL-08. MINOR: new behaviour. |
| 1.2.0 | 2026-12-14 | Round 12-14: voice / video calls (socket + REST + pushes), crash reports, assistant suggestions + phrasing, resilient group / Needl / subgroup loading, notification freshness, network retries; new keys; 12 proposed cases (§7). MINOR: new behaviour only; FR-AST-16, FR-AST-28 and FR-NDL-37 unchanged. |
| 1.1.0 | 2026-12-13 | Round 12-13: played receipts, request note default, Needl/community photos, pins, thread mentions, support email, Haiku assistant; new keys; 8 proposed cases (§6). MINOR: the default request note changes an observable value. |
| 1.0.0 | 2026-12-12 | First version: run instructions as verified, findings F1–F8, proposed cases FR-AUTH-08 / NAV-06 / NAV-07 / NOT-07 / PRO-06, 12-12 contract changes, latency budgets, iOS verification scope. |
