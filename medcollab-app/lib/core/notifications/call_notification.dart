import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart' show debugPrint;
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:medcollab_app/core/config/env_config.dart';
import 'package:medcollab_app/core/notifications/grouped_message_notification.dart';
import 'package:medcollab_app/core/notifications/notification_reply_sender.dart';
import 'package:medcollab_app/core/storage/storage_keys.dart';

/// Ringing notification for an incoming call (beta 12-14, item 7).
///
/// One mechanism whether Vocle is open, in the background or closed: a
/// full-screen, ringtone-looping notification with Answer / Decline. It
/// times out with the server's ring time; the server also sends a
/// `call_cancelled` push when the caller hangs up or another phone answers.
class CallNotification {
  CallNotification._();

  static const channelId = 'calls';
  static const acceptAction = 'call_accept';
  static const declineAction = 'call_decline';
  static const type = 'call_incoming';

  static int idFor(String callId) => ('call-$callId').hashCode & 0x7fffffff;

  static AndroidNotificationChannel get androidChannel => AndroidNotificationChannel(
        channelId,
        'Calls',
        description: 'Incoming voice and video calls',
        importance: Importance.max,
        playSound: true,
        sound: const UriAndroidNotificationSound('content://settings/system/ringtone'),
        audioAttributesUsage: AudioAttributesUsage.notificationRingtone,
        enableVibration: true,
        vibrationPattern: Int64List.fromList([0, 900, 600, 900, 600]),
      );

  /// Shows the ringing notification. [data] is the push / socket payload
  /// (callId, kind, callerName, channelId, expiresAt).
  static Future<void> showIncoming(Map<String, dynamic> data) async {
    final callId = data['callId']?.toString() ?? '';
    if (callId.isEmpty) return;
    final expires = int.tryParse(data['expiresAt']?.toString() ?? '');
    final remaining = expires == null ? 45000 : expires - DateTime.now().millisecondsSinceEpoch;
    if (remaining <= 1000) return; // already over
    final video = data['kind']?.toString() == 'video';
    final name = (data['callerName'] ?? data['title'] ?? 'Doctor').toString();
    try {
      final android = GroupedMessageNotification.plugin
          .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
      await android?.createNotificationChannel(androidChannel);
      await GroupedMessageNotification.plugin.show(
        idFor(callId),
        name,
        video ? 'Incoming video call' : 'Incoming voice call',
        NotificationDetails(
          android: AndroidNotificationDetails(
            channelId,
            'Calls',
            channelDescription: 'Incoming voice and video calls',
            importance: Importance.max,
            priority: Priority.max,
            category: AndroidNotificationCategory.call,
            fullScreenIntent: true,
            ongoing: true,
            autoCancel: false,
            icon: '@mipmap/ic_launcher',
            timeoutAfter: remaining,
            audioAttributesUsage: AudioAttributesUsage.notificationRingtone,
            // FLAG_INSISTENT: the ringtone repeats until answered / declined.
            additionalFlags: Int32List.fromList([4]),
            tag: 'call',
            actions: const [
              AndroidNotificationAction(
                declineAction,
                'Decline',
                showsUserInterface: false,
                cancelNotification: true,
              ),
              AndroidNotificationAction(
                acceptAction,
                'Answer',
                showsUserInterface: true,
                cancelNotification: true,
              ),
            ],
          ),
          iOS: const DarwinNotificationDetails(
            presentAlert: true,
            presentSound: true,
            interruptionLevel: InterruptionLevel.timeSensitive,
          ),
        ),
        payload: jsonEncode({
          'type': type,
          'callId': callId,
          'channelId': data['channelId'],
          'kind': video ? 'video' : 'audio',
          'callerName': name,
          'callerId': data['callerId'],
          'title': name,
        }),
      );
    } catch (e) {
      debugPrint('Call notification failed: $e');
    }
  }

  static Future<void> cancel(String callId) async {
    if (callId.isEmpty) return;
    try {
      await GroupedMessageNotification.plugin.cancel(idFor(callId), tag: 'call');
    } catch (_) {}
  }

  /// Decline from the notification without opening the app (runs in the
  /// notification plugin's background isolate).
  static Future<void> declineInBackground(String callId) async {
    await cancel(callId);
    if (callId.isEmpty) return;
    const storage = FlutterSecureStorage(aOptions: AndroidOptions(encryptedSharedPreferences: true));
    final dio = Dio(BaseOptions(
      baseUrl: EnvConfig.apiBaseUrl,
      connectTimeout: const Duration(seconds: 10),
      receiveTimeout: const Duration(seconds: 10),
      headers: {'Content-Type': 'application/json'},
    ));
    try {
      final token = await storage.read(key: StorageKeys.accessToken);
      await NotificationReplySender.authorized(
        dio,
        token: token ?? '',
        storage: storage,
        call: (bearer) => dio.post<dynamic>(
          '/api/calls/$callId/decline',
          options: Options(headers: {'Authorization': 'Bearer $bearer'}),
        ),
      );
    } catch (e) {
      debugPrint('Call decline failed: $e');
    }
  }

  // ── Hooks into the app (set by CallController; kept here so the push code
  // stays free of feature imports) ──────────────────────────────────────
  /// Ringing notification tapped / answered. Buffered until the app is ready.
  static void Function(Map<String, dynamic> data, {required bool accept})? _onOpen;
  static ({Map<String, dynamic> data, bool accept})? _pendingOpen;

  static set onOpen(void Function(Map<String, dynamic> data, {required bool accept})? f) {
    _onOpen = f;
    final p = _pendingOpen;
    if (f != null && p != null) {
      _pendingOpen = null;
      f(p.data, accept: p.accept);
    }
  }

  static void open(Map<String, dynamic> data, {required bool accept}) {
    final f = _onOpen;
    if (f == null) {
      _pendingOpen = (data: data, accept: accept);
    } else {
      f(data, accept: accept);
    }
  }

  /// A call push arrived while the app is running (foreground).
  static void Function(Map<String, dynamic> data)? onPush;

  /// The server says the call stopped ringing (cancelled / answered elsewhere).
  static void Function(String callId)? onCancelled;

  /// Handles a call-related push in any isolate. Returns true when [data]
  /// was a call push (so it is not shown as a chat message).
  static Future<bool> handlePush(Map<String, dynamic> data, {bool foreground = false}) async {
    final t = data['type']?.toString() ?? '';
    if (t == type) {
      if (foreground && onPush != null) {
        onPush!(data);
      } else {
        await showIncoming(data);
      }
      return true;
    }
    if (t == 'call_cancelled') {
      final id = data['callId']?.toString() ?? '';
      await cancel(id);
      onCancelled?.call(id);
      return true;
    }
    return false;
  }

  static Map<String, dynamic>? decodePayload(String? raw) {
    if (raw == null || raw.isEmpty) return null;
    try {
      final m = jsonDecode(raw);
      return m is Map && m['type'] == type ? Map<String, dynamic>.from(m) : null;
    } catch (_) {
      return null;
    }
  }
}
