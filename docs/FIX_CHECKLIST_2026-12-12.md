# Beta round 12-12 — speed, colour themes, Alerts, swipes, stability (Vocle v37, app 1.0.0+37)

## 1. Slow message / page loading

Measured, not guessed (`medcollab-backend/tests/perf/latency-profile.mjs`: real server + in-memory MongoDB behind a proxy that adds the real network delay to every database command).

| Cause | Fix |
|---|---|
| API server in Railway **US West**, database (Atlas M0) in **Mumbai**: every DB command crossed the Pacific (~230 ms round trip), and the phone in India also talked to the US (~235 ms) | Move the Railway service to **Southeast Asia (Singapore)**, ~30 ms each way to Mumbai and close to India (`railway scale southeast-asia=1 us-west=0`) |
| Every message call (`/api/channels/:id/messages…`) ran the sign-in check **twice** (the `/api/channels` router applies `protect`, finds no route, then the messages router applies it again) — a wasted DB round trip on open / send / read / react | `protect` skips a second check for the same request and token |
| Independent DB reads done one after another (chat access → "clear chat" marker → messages → senders → read receipts; DM list → members → previews; group list → creators → channels; chat info → channel → pins → preview; send → resend check → create → sender → preview → thread count) | Run independent reads/writes together (`Promise.all`); one `populate` per path so they run in parallel |
| `GET /api/users/me` read the account twice | Uses the account `protect` just read live |
| `lastSeenAt` written on every API call (several per second per chat screen) | At most once a minute per user, in the background |
| App: two background "warm the next chats" runs (groups + DMs), each with 2 workers → 4 background requests racing the visible screen on mobile data | One shared queue, at most 2 requests total, starts 1.2 s after the screen asks |
| App: Home and Alerts each fetched the Alerts list at start | Shared (one request) |
| App: after 15 idle minutes every call got 401 → refresh → resend (3 trips) | Login renewed **before** sending when it expires within 30 s |

Server time per call (median, simulated delay; phone↔server trip not included):

| Call | Before (US) | After code fixes (US) | After code + Singapore |
|---|---|---|---|
| Open a chat (messages) | 1.50 s | 1.00 s | 0.36 s |
| Send a message | 1.49 s | 1.00 s | 0.34 s |
| Chat list (DMs) | 1.00 s | 0.75 s | 0.26 s |
| Groups | 1.25 s | 0.99 s | 0.31 s |
| Chat info | 1.25 s | 1.00 s | 0.32 s |
| Alerts | 0.75 s | 0.75 s | 0.26 s |
| Profile (`/me`) | 0.50 s | 0.25 s* | 0.10 s* |

\* after the `/me` change. Phone↔server: ~235 ms (India→US) → ~70–90 ms (India→Singapore).

Rejected on purpose: an in-process cache of the signed-in user (saved one more round trip). Sriram's security case **VOCLE-811** deactivates an account from outside the API process; a cache would have kept that account working for up to 30 s. Authentication reads live account state on every request (`tests/api/live-user-state.test.mjs` guards it).

## 2. Colour theme "added but nothing works"
Cause: the palette changed only Material's `ColorScheme`, while ~160 places read fixed teal constants. Fix: `AppColors` accent tokens (`primary`, `tealPrimary`, `tealDark`, tints) follow the chosen palette; screens rebuild once on change; Vocle teal restores the original colours.

## 3. Alerts filter pills (text and corner radius)
Cause: the horizontal strip stretched each pill to its full height with top-padded text and a 0.5 px outline. Fix: fixed-height stadium pills, centred labels, 1 px outline; "Mark all read" is a proper pill button.

## 4. Swipe on Alerts went to the next page instead of the next filter
Fix: each Alerts filter (All, Mentions, Channels, Handoffs) is a swipeable page synced with the pills, like Messages and Handoffs.

## 5. Swipe ran on to the next main page instead of the next option
Cause: an inner-tab swipe handed off to the next main tab after 28 px of overscroll within the same drag, so one ordinary swipe from the second-to-last option ran past the last one. Fix: only a swipe that **starts** on the first/last option (and pulls 56 px) leaves the page. Regression test fails on the old code, passes now.

## Also fixed
- **Server could stop itself:** five fire-and-forget DB writes had no error handling; an unhandled rejection made the server shut down and **exit 0**, which Railway's `ON_FAILURE` policy does not restart. Background writes are now caught (`utils/background.js`); a real fault exits 1; restart retries 3 → 10. (Found by Sriram's Cloudinary transport test, which crashed after passing.)
- **"Application not found" on sign-in** (10 Dec outage): the app now shows "Vocle server is unavailable right now. Please try again in a few minutes." for hosting-edge responses.

## Verification
- App: 315/315 tests; `flutter analyze` 0 errors. New: `test/beta_1212_test.dart`; swipe edge test in `test/functional_regression/tab_history_test.dart` (fails on old code); prefetch queue tests.
- Server: API suites all pass (incl. new `live-user-state`); push-routing unit 3/3; Sriram's offline security checks pass (manifest, media, data, Cloudinary self/transport).
- Tester's functional catalog: see the run in the v37 report.
