import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' show DartPluginRegistrant;

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter/widgets.dart';
import 'package:medcollab_app/core/notifications/firebase_options_env.dart';
import 'package:medcollab_app/core/chat/active_chat_tracker.dart';
import 'package:medcollab_app/core/notifications/call_notification.dart';
import 'package:medcollab_app/core/notifications/grouped_message_notification.dart';
import 'package:medcollab_app/core/notifications/notification_reply_sender.dart';
import 'package:medcollab_app/core/storage/secure_storage_service.dart';
import 'package:medcollab_app/features/auth/data/repositories/user_repository.dart';

/// Top-level background handler — must be a top-level function.
@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  WidgetsFlutterBinding.ensureInitialized();
  try {
    await FirebaseOptionsEnv.initialize();
  } catch (_) {
    // Firebase not configured on this build.
  }
  await _ensureLocalNotifications();
  // Calls ring (or stop ringing) instead of showing as a chat line.
  if (await CallNotification.handlePush(message.data)) return;
  await GroupedMessageNotification.showFromRemote(message);
}

/// Inline Reply / Mark as read from the shade. Android runs this in the
/// notification plugin's own background isolate — ALWAYS, even while the
/// app is open. Plugins written in Dart (shared_preferences, the
/// notifications plugin itself) are not registered there until
/// [DartPluginRegistrant.ensureInitialized]; without it the re-post that
/// ends the reply spinner threw, so the reply looked stuck forever
/// (beta 11-14, issue 7).
@pragma('vm:entry-point')
Future<void> onBackgroundNotificationResponse(
  NotificationResponse response,
) async {
  if (response.actionId == CallNotification.declineAction) {
    try {
      WidgetsFlutterBinding.ensureInitialized();
      DartPluginRegistrant.ensureInitialized();
      await _ensureLocalNotifications();
    } catch (_) {}
    final call = CallNotification.decodePayload(response.payload);
    await CallNotification.declineInBackground(call?['callId']?.toString() ?? '');
    return;
  }
  if (response.actionId != NotificationReplySender.replyAction &&
      response.actionId != NotificationReplySender.markReadAction) {
    return;
  }
  try {
    WidgetsFlutterBinding.ensureInitialized();
    DartPluginRegistrant.ensureInitialized();
    await _ensureLocalNotifications();
  } catch (e) {
    debugPrint('Shade action: isolate setup failed: $e');
  }
  final outcome = await NotificationReplySender.send(response);
  debugPrint('SHADE_REPLY_${outcome.name.toUpperCase()}');
}

Future<void> _ensureLocalNotifications() async {
  const androidInit = AndroidInitializationSettings('@mipmap/ic_launcher');
  const iosInit = DarwinInitializationSettings();
  await GroupedMessageNotification.plugin.initialize(
    const InitializationSettings(android: androidInit, iOS: iosInit),
    onDidReceiveNotificationResponse: _onLocalNotificationResponse,
    onDidReceiveBackgroundNotificationResponse:
        onBackgroundNotificationResponse,
  );
}

void _onLocalNotificationResponse(NotificationResponse response) {
  final call = CallNotification.decodePayload(response.payload);
  if (call != null) {
    if (response.actionId == CallNotification.declineAction) {
      unawaited(CallNotification.declineInBackground(call['callId']?.toString() ?? ''));
    } else {
      CallNotification.open(call, accept: response.actionId == CallNotification.acceptAction);
    }
    return;
  }
  if (response.actionId == NotificationReplySender.replyAction ||
      response.actionId == NotificationReplySender.markReadAction) {
    unawaited(NotificationReplySender.send(response).then((outcome) {
      debugPrint('SHADE_REPLY_${outcome.name.toUpperCase()}');
    }));
    return;
  }
  final raw = response.payload;
  if (raw == null || raw.isEmpty) return;
  try {
    final map = jsonDecode(raw) as Map<String, dynamic>;
    FcmService.tapController.add(PushPayload.fromMap(map));
  } catch (_) {}
}

/// Push notification payload used for deep-link routing after tap.
class PushPayload {
  const PushPayload({
    required this.type,
    this.notificationId,
    this.spaceId,
    this.channelId,
    this.messageId,
    this.handoffId,
    this.title,
    this.body,
    this.voiceMode = false,
  });

  factory PushPayload.fromMap(Map<String, dynamic> data) {
    return PushPayload(
      type: data['type']?.toString() ?? '',
      notificationId: data['notificationId']?.toString(),
      spaceId: data['spaceId']?.toString(),
      channelId: data['channelId']?.toString(),
      messageId: data['messageId']?.toString(),
      handoffId: data['handoffId']?.toString(),
      title: data['title']?.toString(),
      body: data['body']?.toString(),
      voiceMode: data['voiceMode']?.toString() == 'true',
    );
  }

  final String type;
  final String? notificationId;
  final String? spaceId;
  final String? channelId;
  final String? messageId;
  final String? handoffId;
  final String? title;
  final String? body;

  /// A Needl Voice clip: opens the voice space, not the text chat.
  final bool voiceMode;

  bool get isEmergency =>
      type.toLowerCase().contains('emergency') ||
      type == 'emergency_alert';

  bool get isHandoff => type.toLowerCase().contains('handoff');
}

/// Registers FCM tokens with the MedCollab API and shows foreground banners.
class FcmService {
  FcmService({
    required UserRepository userRepository,
    required SecureStorageService storage,
  })  : _userRepository = userRepository,
        _storage = storage;

  final UserRepository _userRepository;
  final SecureStorageService _storage;

  static final tapController = StreamController<PushPayload>.broadcast();

  StreamSubscription<String>? _tokenRefreshSub;
  StreamSubscription<RemoteMessage>? _foregroundSub;
  StreamSubscription<RemoteMessage>? _openedSub;

  bool _initialized = false;
  bool _firebaseReady = false;
  /// Cold-start getInitialMessage can fire before MedCollabApp subscribes to
  /// the broadcast tap stream (main.dart and device launch both init FCM first).
  PushPayload? _pendingColdStartTap;

  /// Stream of notification taps (foreground local + background/terminated).
  Stream<PushPayload> get onNotificationTap => tapController.stream;

  /// Drain a tap that arrived before any listener existed (FR-JRN-06).
  PushPayload? takePendingColdStartTap() {
    final pending = _pendingColdStartTap;
    _pendingColdStartTap = null;
    return pending;
  }

  bool get isReady => _firebaseReady;

  Future<void> initialize() async {
    if (_initialized) return;
    _initialized = true;

    if (kIsWeb) return;

    try {
      await FirebaseOptionsEnv.initialize();
      _firebaseReady = true;
    } catch (e, st) {
      debugPrint('FCM: Firebase not configured — push disabled ($e)');
      debugPrint('$st');
      return;
    }

    FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);

    await _initLocalNotifications();
    ActiveChatTracker.instance.onEnter =
        (id) => unawaited(GroupedMessageNotification.clear(id));
    // Permission is requested after sign-in (registerTokenWithBackend), not
    // during launch, where the system dialog blocked the first screen.

    final launch = await GroupedMessageNotification.plugin
        .getNotificationAppLaunchDetails();
    final launchResponse = launch?.notificationResponse;
    if ((launch?.didNotificationLaunchApp ?? false) &&
        launchResponse != null) {
      _onLocalNotificationResponse(launchResponse);
    }

    // Create Android channels matching backend `channelId` values.
    await _ensureAndroidChannels();

    _foregroundSub =
        FirebaseMessaging.onMessage.listen(_onForegroundMessage);
    _openedSub =
        FirebaseMessaging.onMessageOpenedApp.listen(_onMessageOpened);

    final initial = await FirebaseMessaging.instance.getInitialMessage();
    if (initial != null) {
      _emitTap(initial);
    }
  }

  /// Call after the user is authenticated so the token reaches our API.
  Future<void> registerTokenWithBackend() async {
    // Push is set up lazily at sign-in (REQ 13); idempotent.
    await initialize();
    if (!_firebaseReady) return;

    try {
      await _requestPermissions();

      // Listen first: on iOS the first FCM token often arrives only after
      // Apple's APNs token, i.e. after getToken() below has already failed.
      _tokenRefreshSub?.cancel();
      _tokenRefreshSub =
          FirebaseMessaging.instance.onTokenRefresh.listen((newToken) async {
        await _storage.saveFcmToken(newToken);
        try {
          await _userRepository.registerFcmToken(newToken);
        } catch (e) {
          debugPrint('FCM: token refresh register failed: $e');
        }
      });

      // iOS: FCM can issue a token only once APNs has given one to the app
      // (asking earlier throws "apns-token-not-set"). Wait up to ~10 s.
      if (!kIsWeb && Platform.isIOS) {
        String? apns;
        for (var i = 0; i < 20 && apns == null; i++) {
          apns = await FirebaseMessaging.instance.getAPNSToken();
          if (apns == null) await Future<void>.delayed(const Duration(milliseconds: 500));
        }
        if (apns == null) {
          debugPrint('FCM: no APNs token yet (simulator, or push not enabled) — will register on refresh');
          return;
        }
      }

      final token = await FirebaseMessaging.instance.getToken();
      if (token == null || token.isEmpty) {
        debugPrint('FCM: no device token yet');
        return;
      }
      await _storage.saveFcmToken(token);
      await _userRepository.registerFcmToken(token);
      debugPrint('FCM: token registered with API');
    } catch (e) {
      debugPrint('FCM: registerTokenWithBackend failed: $e');
    }
  }

  /// Best-effort: tell backend to drop this device token on logout.
  Future<String?> prepareLogoutToken() async {
    if (!_firebaseReady) return _storage.getFcmToken();
    try {
      return await FirebaseMessaging.instance.getToken() ??
          await _storage.getFcmToken();
    } catch (_) {
      return _storage.getFcmToken();
    }
  }

  Future<void> clearLocalToken() async {
    try {
      if (_firebaseReady) {
        await FirebaseMessaging.instance.deleteToken();
      }
    } catch (_) {}
  }

  Future<void> dispose() async {
    await _tokenRefreshSub?.cancel();
    await _foregroundSub?.cancel();
    await _openedSub?.cancel();
    // Shared across the process — do not close on one service dispose.
  }

  Future<void> _initLocalNotifications() => _ensureLocalNotifications();

  Future<void> _requestPermissions() async {
    final messaging = FirebaseMessaging.instance;
    await messaging.requestPermission(
      alert: true,
      badge: true,
      sound: true,
      criticalAlert: true,
      provisional: false,
    );

    if (Platform.isAndroid) {
      final android = GroupedMessageNotification.plugin
          .resolvePlatformSpecificImplementation<
              AndroidFlutterLocalNotificationsPlugin>();
      await android?.requestNotificationsPermission();
    }
  }

  Future<void> _ensureAndroidChannels() async {
    if (!Platform.isAndroid) return;
    final android = GroupedMessageNotification.plugin
        .resolvePlatformSpecificImplementation<
            AndroidFlutterLocalNotificationsPlugin>();
    if (android == null) return;

    await android.createNotificationChannel(
      const AndroidNotificationChannel(
        'messages',
        'Messages',
        description: 'Clinical chat, mentions, and updates',
        importance: Importance.high,
      ),
    );
    await android.createNotificationChannel(CallNotification.androidChannel);
    await android.createNotificationChannel(
      const AndroidNotificationChannel(
        'emergency',
        'Emergency',
        description: 'Emergency channel alerts — high priority',
        importance: Importance.max,
        playSound: true,
        enableVibration: true,
      ),
    );
  }

  Future<void> _onForegroundMessage(RemoteMessage message) async {
    final notification = message.notification;
    final data = message.data;
    final title = notification?.title ?? data['title']?.toString() ?? 'Vocle';
    final body = notification?.body ?? data['body']?.toString() ?? '';
    if (await CallNotification.handlePush(data, foreground: true)) return;
    final payload = PushPayload.fromMap({
      ...data,
      'title': title,
      'body': body,
    });

    // Already reading this chat — skip noisy local banner.
    if (!payload.isEmergency &&
        ActiveChatTracker.instance.isViewing(payload.channelId)) {
      return;
    }

    await GroupedMessageNotification.show(
      title: title,
      body: body,
      data: {
        ...data,
        'title': title,
        'body': body,
      },
    );
  }

  void _onMessageOpened(RemoteMessage message) => _emitTap(message);

  void _emitTap(RemoteMessage message) {
    final data = Map<String, dynamic>.from(message.data);
    // iOS shows call pushes as a normal alert: tapping it opens the call.
    if (data['type']?.toString() == CallNotification.type) {
      CallNotification.open(data, accept: false);
      return;
    }
    if (message.notification?.title != null) {
      data.putIfAbsent('title', () => message.notification!.title);
    }
    if (message.notification?.body != null) {
      data.putIfAbsent('body', () => message.notification!.body);
    }
    final payload = PushPayload.fromMap(data);
    if (!tapController.hasListener) {
      _pendingColdStartTap = payload;
    }
    tapController.add(payload);
  }
}
