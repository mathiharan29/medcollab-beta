import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';

/// Firebase options for iOS supplied at build time, so the iOS app needs no
/// `GoogleService-Info.plist` inside the Xcode project:
///
/// ```
/// flutter build ios --dart-define=FIREBASE_IOS_API_KEY=... \
///   --dart-define=FIREBASE_IOS_APP_ID=1:...:ios:... \
///   --dart-define=FIREBASE_MESSAGING_SENDER_ID=... \
///   --dart-define=FIREBASE_PROJECT_ID=... \
///   --dart-define=FIREBASE_IOS_BUNDLE_ID=com.example.medcollabApp
/// ```
///
/// Values come from Firebase console → Project settings → Your apps → iOS.
/// When they are absent (or on Android, which reads google-services.json),
/// this returns null and the default `Firebase.initializeApp()` is used.
class FirebaseOptionsEnv {
  FirebaseOptionsEnv._();

  static const _apiKey = String.fromEnvironment('FIREBASE_IOS_API_KEY');
  static const _appId = String.fromEnvironment('FIREBASE_IOS_APP_ID');
  static const _senderId = String.fromEnvironment('FIREBASE_MESSAGING_SENDER_ID');
  static const _projectId = String.fromEnvironment('FIREBASE_PROJECT_ID');
  static const _bundleId = String.fromEnvironment('FIREBASE_IOS_BUNDLE_ID');

  static FirebaseOptions? get current {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.iOS) return null;
    if (_apiKey.isEmpty || _appId.isEmpty || _senderId.isEmpty || _projectId.isEmpty) return null;
    return FirebaseOptions(
      apiKey: _apiKey,
      appId: _appId,
      messagingSenderId: _senderId,
      projectId: _projectId,
      iosBundleId: _bundleId.isEmpty ? null : _bundleId,
    );
  }

  /// Initialise Firebase with the build-time iOS options when present.
  static Future<FirebaseApp> initialize() {
    final options = current;
    return options == null ? Firebase.initializeApp() : Firebase.initializeApp(options: options);
  }
}
