# Beta round 12-13 — 16 items (Vocle v38, app 1.0.0+38)

| # | Report | Cause | Fix |
|---|---|---|---|
| 1 | Background notifications show old, already-read messages | Pushes are handled in a background isolate whose SharedPreferences cache never saw the main app's `clear()` (on opening the chat), so old lines came back with the next push; chats read in Alerts or on another device were never cleared | `prefs.reload()` before every read/clear; the app forgets the shade history of every chat the server says has nothing unread (`pruneRead`, on every unread refresh, "Mark read", "Mark all read"); lines older than 24 h are dropped |
| 2 | No way to see the receiver played a voice message | Only "seen" existed | `playedBy` on voice messages, `POST …/messages/:id/played` (idempotent, not the sender, honours read-receipts-off; a play also counts as seen), live `message_updated`; sender's mic turns blue **Played** (tap → who and when) |
| 3 | "Could not load direct messages" | The request timed out on the old US server (log at 15:56 IST shows no response); one failed request blanked the whole tab, with no retry | Server already faster + Singapore; the tab keeps the last list with a "Couldn't refresh · Retry" bar, retries once after 3 s, and offers **Retry** when nothing loaded |
| 4 | Tapping a person in the Needl member list closed it | The tap closed the sheet, then used a context from the closed sheet → nothing shown | Profile card opens on top of the list (Back returns to it) |
| 5 | Gaps in front of every message | Received bubbles had a 3 px accent stripe + 12 px padding; sent 12 px | Even hairline border, 10 px padding |
| 6 / 11 | Transcripts force mixed speech into English | Recognition locked to `en-IN` | **Voice & transcript languages** setting (11 Indian languages); Android 14+ language detection + in-clip language switching across them; assistant understands and answers mixed language, keeps the doctor's script |
| 7 | Feedback / bug report / mail reach the team? | Tickets stored + in ops admin; no inbox alert | Verified all three are stored; optional email alert per ticket via Resend (`RESEND_API_KEY`, `SUPPORT_EMAIL_TO`) |
| 8 | AI for the voice assistant | Needed an API key | Claude **Haiku 5.5** default (cheap, fast), Sonnet 5.5 via `ASSISTANT_MODEL`; refusal fallback only where supported; key set by the user on Railway |
| 9 | Website review | — | Review only (see release report) |
| 10 | Could pick only one emoji at a time | Picker closed after each tap | Picker stays open: each tap applies (inserted / reaction toggled), chosen ones highlighted, **Done** |
| 12 | Change the group display picture | Needls had no photo; community photo not editable in the app | Needl photo (any member; set/remove; activity line) and community photo (admins); trusted storage only |
| 13 | @tag not working in threads | Thread screen used the plain composer and never sent `mentions` | Mention-aware composer with the chat's members; mentions sent and notified |
| 14 | New community / Needl shows a member's photo | Header/rows used `peer.avatarUrl` before knowing the chat is a group | Group chats use their own photo or the default group icon, never a member's |
| 15 | Pin favourites on top | — | Pin / unpin (long-press) DMs, Needls, communities and channels; server-stored (`pinnedChats`, max 10), newest first, pin icon |
| 16 | Message requests should always carry a note | Note optional | Dialog pre-filled "Hi Dr X, I'm Dr Y (role, institution). I'd like to connect on Vocle."; server adds a default note if empty |

Also (from round 12-12, deployed): Railway service moved to **Southeast Asia** (phone → server 247 ms → ~61 ms).
