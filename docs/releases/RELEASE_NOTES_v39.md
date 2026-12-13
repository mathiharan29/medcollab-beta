# Vocle v39 — release notes

**App 1.0.0 (39) · 14 Dec 2026 · Android APK `Vocle-v39.apk` · server: see `TEST_REPORT_v39.md`**

## New
- **Voice and video calls** — open any one-to-one chat and tap 📞 (voice) or 🎥 (video) at the top. The other doctor's phone rings full-screen, even when locked or when Vocle is closed, with *Answer* / *Decline*. During a call: Mute, Speaker, Camera on/off, Flip camera, End. If a call isn't answered within 45 seconds it becomes a missed call, and the chat shows a line such as "📞 Voice call · 3:12" or "📞 Missed voice call".
  - Call audio and video are encrypted between the two phones and never recorded. Only the call's time and length are kept, for the line in the chat.
  - Calls work in one-to-one chats. Group and Needl calls are not in this version.

## Fixed
- **Groups open and load reliably.** Tapping a group shows its channels (as before), but a slow or dropped connection no longer shows "No subgroups yet". You now see "Could not load" with *Retry*, and Vocle retries once by itself.
- **"Could not load groups" on first open is fixed.** When a list loaded before, it stays on screen while refreshing. If a refresh fails, a small "Couldn't refresh" bar appears instead of an error page. Vocle retries automatically.
- **Faster and steadier first opens.** A dropped connection is retried within a second, instead of waiting up to 40 seconds. A network error no longer signs you out.
- **Group and Needl notifications are back.** New messages no longer disappear from the notification shade the moment they arrive.
- **The voice assistant understands more ways of saying things.** "Hello, send hi to Mathiharan", "Send Hi message to Mathi Haran", "Say good morning to Bala" and "Can you tell Bala bed 7 is stable" all work now.
  - When the name isn't clear (for example "Motihari"), the assistant shows the doctors it might mean and asks you to tap one. It never sends to a guessed person.
- **Clearer assistant replies.** It no longer mentions an AI setting. It says it only does app actions (send messages, open chats, create handoffs, mark alerts read, set your status).
- **Crash reports.** If a screen fails, Vocle shows a friendly message instead of a grey or red page. It also tells our team which screen it was, without any message content, so it can be fixed.

## Known limits
- Calls between phones on some mobile networks need a relay server, which we're setting up. Until then, a few calls may fail to connect ("Could not connect the call").
- iPhone: calls ring as a normal notification for now. The full-screen ringing like WhatsApp needs Apple CallKit and comes later.
