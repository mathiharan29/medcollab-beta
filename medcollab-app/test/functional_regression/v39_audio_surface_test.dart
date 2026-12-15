import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:medcollab_app/core/notifications/grouped_message_notification.dart';
import 'package:medcollab_app/core/speech/speech_languages.dart';
import 'package:medcollab_app/core/speech/speech_service.dart';
import 'package:medcollab_app/features/messages/data/models/message_read_receipt.dart';
import 'package:medcollab_app/features/messages/presentation/widgets/voice_note.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('FR-NOT-08 unread reconciliation preserves fresh shade lines at the boundary', () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    AndroidFlutterLocalNotificationsPlugin.registerWith();
    const platform = MethodChannel('dexterous.com/flutter/local_notifications');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final cancelled = <String>[];
    messenger.setMockMethodCallHandler(platform, (call) async {
      if (call.method == 'cancel') {
        cancelled.add((call.arguments as Map)['tag'] as String);
      }
      return null;
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(platform, null);
      debugDefaultTargetPlatformOverride = null;
    });

    final now = DateTime.utc(2026, 12, 15, 12);
    final data = {
      'fresh': 119999,
      'boundary': 120000,
      'older': 120001,
      'unread': 120001,
    };
    String key(String id) => 'vocle_notif_lines_$id';
    SharedPreferences.setMockInitialValues({
      for (final row in data.entries)
        key(row.key): jsonEncode([
          {'text': 'Synthetic line', 'at': now.millisecondsSinceEpoch - row.value}
        ]),
      'unrelated': 'keep',
    });
    await GroupedMessageNotification.pruneRead({'unread'}, now: now);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(key('fresh')), isNotNull);
    expect(prefs.getString(key('boundary')), isNull);
    expect(prefs.getString(key('older')), isNull);
    expect(prefs.getString(key('unread')), isNotNull);
    expect(cancelled, unorderedEquals(['boundary', 'older']));

    await GroupedMessageNotification.clear('fresh');
    expect(prefs.getString(key('fresh')), isNull);
    await GroupedMessageNotification.pruneRead(
      {}, now: now.add(GroupedMessageNotification.freshFor),
    );
    expect(prefs.getString(key('unread')), isNull);
    expect(cancelled, unorderedEquals(['boundary', 'older', 'fresh', 'unread']));
    expect(prefs.getString('unrelated'), 'keep');
  });

  test('FR-AST-46 locale order persists and is sent on both speech channels', () async {
    SharedPreferences.setMockInitialValues({});
    final languages = SpeechLanguages.instance..resetForTest();
    addTearDown(languages.resetForTest);
    await languages.set(['ta-IN', 'en-IN', 'invalid', 'ta-IN']);
    languages.resetForTest();
    await languages.load();
    expect(languages.tags, ['ta-IN', 'en-IN']);
    expect(languages.primary, 'ta-IN');

    const platform = MethodChannel('vocle/speech');
    const events = MethodChannel('vocle/speech/events');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final captured = <MethodCall>[];
    final listenInvoked = Completer<void>();
    messenger.setMockMethodCallHandler(events, (call) async => null);
    messenger.setMockMethodCallHandler(platform, (call) async {
      captured.add(call);
      if (call.method == 'startListening') listenInvoked.complete();
      return call.method == 'transcribeFile' ? ' Synthetic recognizer result ' : null;
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(platform, null);
      messenger.setMockMethodCallHandler(events, null);
    });
    final speech = PlatformSpeechService()..hints = const ['Synthetic doctor'];
    expect(await speech.transcribeFile('synthetic.wav'), 'Synthetic recognizer result');
    final subscription = speech.listen().listen((_) {});
    addTearDown(subscription.cancel);
    await listenInvoked.future;
    await subscription.cancel();
    expect(captured.map((call) => call.method), ['transcribeFile', 'startListening']);
    for (final call in captured) {
      expect((call.arguments as Map)['language'], 'ta-IN');
      expect((call.arguments as Map)['languages'], ['ta-IN', 'en-IN']);
    }
    expect((captured.last.arguments as Map)['hints'], ['Synthetic doctor']);
    await languages.set(const []);
    languages.resetForTest();
    await languages.load();
    expect(languages.tags, ['en-IN']);
  });

  testWidgets('FR-VCE-18 a played update shows only on the sender copy', (tester) async {
    final previous = VoiceNotePlayback.instance;
    VoiceNotePlayback.instance = VoiceNotePlayback(engineFactory: _FakeVoicePlayer.new);
    addTearDown(() {
      VoiceNotePlayback.instance.resetForTest();
      VoiceNotePlayback.instance = previous;
    });
    final playback = <String>[];
    final receipts = [MessageReadReceipt(userId: 'peer', readAt: DateTime.utc(2026, 12, 15, 9))];

    Future<void> render(List<MessageReadReceipt> playedBy) =>
        tester.pumpWidget(MaterialApp(
          home: Scaffold(
            body: Column(children: [
              VoiceNoteBubble(messageId: 'sender-copy', url: null, isMine: true, playedBy: playedBy),
              VoiceNoteBubble(
                messageId: 'receiver-copy',
                url: 'https://synthetic.invalid/clip.wav',
                isMine: false,
                playedBy: playedBy,
                onPlay: () => playback.add('receiver-copy'),
              ),
            ]),
          ),
        ));

    final senderIndicator = find.byKey(const Key('voice-played-sender-copy'));
    final receiverIndicator = find.byKey(const Key('voice-played-receiver-copy'));
    await render(const []);
    expect(senderIndicator, findsNothing);
    await tester.tap(find.bySemanticsLabel('Play voice message').last);
    await tester.pump();
    expect(playback, ['receiver-copy']);
    for (var i = 0; i < 2; i++) {
      await render(receipts);
      expect(senderIndicator, findsOneWidget);
      expect(receiverIndicator, findsNothing);
      expect(find.text(' Played'), findsOneWidget);
    }
  });
}

class _FakeVoicePlayer implements VoicePlayerEngine {
  @override
  Stream<Duration> get positions => const Stream.empty();
  @override
  Stream<bool> get playing => const Stream.empty();
  @override
  Stream<bool> get completed => const Stream.empty();
  @override
  Future<Duration?> load(String url) async => const Duration(seconds: 4);
  @override
  Future<void> play() async {}
  @override
  Future<void> pause() async {}
  @override
  Future<void> stop() async {}
  @override
  Future<void> seek(Duration position) async {}
  @override
  Future<void> setSpeed(double speed) async {}
}
