# Changelog

Newest first. Process: see `AGENTS.md`. App version = `medcollab-app/pubspec.yaml`; server = git SHA in `/health`.

## v39 — 1.0.0+39 — 2026-12-14
Voice and video calls in 1:1 chats (WebRTC, full-screen ringing, missed calls), crash reports, groups / Needl / subgroups load reliably (keep last list, auto-retry), GET retry on dropped connections + shorter timeouts, group/Needl notifications no longer pruned on arrival, voice assistant phrasing + "did you mean" suggestions.
Docs: `docs/FIX_CHECKLIST_2026-12-14.md`, `docs/releases/RELEASE_NOTES_v39.md`, `docs/releases/TEST_REPORT_v39.md`, verifier spec v1.2.0 / v1.3.0. Device check fixes: in-app ringtone (no banner over the call page); a dropped participant ends a live call after 20 s.

## v38 — 1.0.0+38 — 2026-12-13
Voice "Played", pinned chats, Needl/community photos, multi-emoji picker, multilingual transcripts (Android 14+), request note, thread @mentions, notification history fix, resilient DM tab, bubble spacing, Claude Haiku 5.5 assistant, support email alerts (optional).
Docs: `docs/FIX_CHECKLIST_2026-12-13.md`, `docs/releases/RELEASE_NOTES_v38.md`, `docs/releases/TEST_REPORT_v38.md`, verifier spec v1.1.0.

## v37 — 1.0.0+37 — 2026-12-12 (server `2812aa3`)
Speed: one auth per request, parallel DB work, `/me` single read, lastSeen throttle, prefetch queue, proactive login renewal; server moved to Railway Southeast Asia. Colour themes recolour the app, Alerts pills + swipeable filter pages, swipe edge rule, friendly "server unavailable", background-write crash fix. iOS project (`feature/ios-support`).
Docs: `docs/FIX_CHECKLIST_2026-12-12.md`, verifier spec v1.0.0.

## v36 — 1.0.0+36 — 2026-11-26 (server `459c7a7`)
Forward as a copy, several reactions per person, handoff voice reply, missed pushes, camera → gallery, Needl Voice in the chat header.
Docs: `docs/FIX_CHECKLIST_2026-11-26.md`.

## v35 and earlier
See `docs/FIX_CHECKLIST_2026-11-18.md`, `-11-14.md`, `-11-08.md` and `PROJECT_LEAD_SUMMARY.md`.
