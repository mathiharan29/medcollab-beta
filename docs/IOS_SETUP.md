# Vocle on iOS — setup and status

Branch: `feature/ios-support`. Same Dart code as Android; this branch adds the
iOS project configuration and the native pieces Android had in Kotlin.

## What was done

| Area | Change |
|---|---|
| App name / icon | Home-screen name **Vocle**; Vocle icon for every iOS size (`flutter_launcher_icons`, `ios: true`) |
| Minimum iOS | **15.0** (required by Firebase 12 / `firebase_messaging` 16) — Podfile, Xcode project, framework plist |
| CocoaPods | `ios/Podfile` (Flutter template, all pods built for iOS 15); xcconfigs include the Pods settings |
| Permissions (`Info.plist`) | Camera, microphone, photo library (pick + save), contacts, speech recognition — each with a clear reason; missing keys would crash the app on first use |
| Push | `remote-notification` background mode; `Runner.entitlements` with `aps-environment`; app is the notification-centre delegate; FCM token now registers even when Apple's APNs token arrives late (listener attached first, wait up to 10 s) |
| Firebase config | No `GoogleService-Info.plist` needed in Xcode: pass the iOS values at build time (`--dart-define`, see below) — `lib/core/notifications/firebase_options_env.dart` |
| Speech (Needl Voice, voice assistant) | `SpeechBridge` in Swift (`ios/Runner/AppDelegate.swift`) implements the same `vocle/speech` channel as Android: live recognition with partial results, level meter, pause detection, colleague-name hints, file transcription, on-device recognition when supported, text-to-speech, mic / speech permission, open Settings |
| Network | HTTPS only in release; `NSAllowsLocalNetworking` for a laptop backend during development |
| Other | `ITSAppUsesNonExemptEncryption = NO` (standard TLS only); `url_launcher` schemes (tel, sms, mailto, https, whatsapp) |
| CI | `docs/ci/vocle-ios-build.yml` (move to `.github/workflows/` to enable — needs a GitHub token with the `workflow` scope): on macOS 15 with Flutter 3.29.3 — analyze, `pod install`, unsigned release build for iPhone, Simulator build uploaded as an artifact |

Already iOS-ready (no change needed): MSG91 sign-in (pure Dart HTTP), SMS code
autofill (iOS one-time-code field; the Android SMS reader is skipped), all other
plugins (camera, image/file picker, record, just_audio, contacts, secure
storage, notifications, share, open file) support iOS 15. The server already
sends an APNs alert with every push, so notifications show on iOS when the
app is closed.

## Pending — needs you (cannot be done from this repository)

1. **Apple Developer Program** membership (USD 99/year) for the team that will publish Vocle.
2. **Bundle ID**: today `com.example.medcollabApp` (Flutter default). Apple does not accept `com.example.*` for distribution — choose the final ID (e.g. `in.vocle.app`), then change `PRODUCT_BUNDLE_IDENTIFIER` in `ios/Runner.xcodeproj/project.pbxproj` (3 places) and register it in the Apple Developer portal with the **Push Notifications** capability.
3. **Signing**: in Xcode → Runner → Signing & Capabilities, pick the team (sets `DEVELOPMENT_TEAM`), or provide a distribution certificate + provisioning profile to CI.
4. **Firebase iOS app**: Firebase console → Project settings → Add app → iOS with the bundle ID. Note the API key, App ID, sender ID and project ID and build with:
   ```
   flutter build ipa --release \
     --dart-define=FIREBASE_IOS_API_KEY=... \
     --dart-define=FIREBASE_IOS_APP_ID=1:...:ios:... \
     --dart-define=FIREBASE_MESSAGING_SENDER_ID=... \
     --dart-define=FIREBASE_PROJECT_ID=... \
     --dart-define=FIREBASE_IOS_BUNDLE_ID=<bundle id>
   ```
5. **APNs key**: Apple Developer → Keys → create an APNs auth key (.p8) and upload it in Firebase console → Cloud Messaging → Apple app configuration. Without it no push reaches iPhones.
6. **App Store Connect**: create the app, privacy questions (health-adjacent data: messages, photos, voice — collected for app functionality, not tracking), screenshots, then TestFlight for the beta doctors.
7. **Critical alerts** (optional): the app asks for them; Apple grants the entitlement only on request with a medical justification.

## Run it

- **Simulator (no Apple account):** download the `vocle-ios-simulator-*` artifact from the GitHub Actions run, unzip, drag `Runner.app` onto a booted Simulator (or `xcrun simctl install booted Runner.app`). Push does not work on the Simulator; everything else does (use the microphone of the Mac).
- **iPhone (needs signing):** on a Mac, `cd medcollab-app && flutter run --release` with the iPhone connected, after steps 1–3.

## Known iOS differences

- iOS shows each permission prompt only once; after "Don't Allow" the app offers **Open Settings** (same as Android's "blocked" state).
- APNs keeps only the latest notification per app while a phone is offline; on reconnect the app's Alerts list (server inbox) still has every alert.
- Voice recognition uses Apple's engine: on-device for supported languages (English variants on recent iPhones), otherwise Apple's service. Accuracy for names benefits from the colleague-name hints, as on Android.
