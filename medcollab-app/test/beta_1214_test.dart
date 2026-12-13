// Beta round 12-14: groups loading, first-load errors, network retries,
// crash reports, group/Needl notifications, voice assistant phrasing, calls.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medcollab_app/core/diagnostics/crash_reporter.dart';
import 'package:medcollab_app/core/network/api_client.dart';
import 'package:medcollab_app/core/notifications/call_notification.dart';
import 'package:medcollab_app/core/notifications/grouped_message_notification.dart';
import 'package:medcollab_app/features/calls/call_controller.dart';
import 'package:medcollab_app/features/calls/call_page.dart';
import 'package:medcollab_app/features/voice_bot/domain/voice_actions.dart';
import 'package:medcollab_app/features/voice_bot/domain/voice_command_parser.dart';
import 'package:medcollab_app/shared/presentation/widgets/resilient_future_builder.dart';
import 'package:shared_preferences/shared_preferences.dart';

DioException _dio(DioExceptionType type, {Object? error, Response<dynamic>? response}) => DioException(
      requestOptions: RequestOptions(path: '/api/spaces'),
      type: type,
      error: error,
      response: response,
    );

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('items 3/4: a dropped connection is retried for reads', () {
    test('closed / reset connections and socket errors count as dropped', () {
      expect(ApiClient.isDroppedConnection(_dio(DioExceptionType.unknown, error: const HttpException('Connection closed before full header was received'))), isTrue);
      expect(ApiClient.isDroppedConnection(_dio(DioExceptionType.unknown, error: const SocketException('Connection reset by peer'))), isTrue);
      expect(ApiClient.isDroppedConnection(_dio(DioExceptionType.connectionError)), isTrue);
    });

    test('an answer from the server, a timeout or a cancel is not', () {
      final answered = _dio(
        DioExceptionType.badResponse,
        response: Response<dynamic>(requestOptions: RequestOptions(path: '/x'), statusCode: 500),
      );
      expect(ApiClient.isDroppedConnection(answered), isFalse);
      expect(ApiClient.isDroppedConnection(_dio(DioExceptionType.receiveTimeout)), isFalse);
      expect(ApiClient.isDroppedConnection(_dio(DioExceptionType.cancel)), isFalse);
      expect(ApiClient.isDroppedConnection(_dio(DioExceptionType.unknown, error: const FormatException('bad json'))), isFalse);
    });
  });

  group('item 3: lists keep the last data and retry', () {
    testWidgets('first failure → error with Retry (auto-retried once)', (tester) async {
      var retries = 0;
      final failing = Completer<List<String>>();
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: ResilientFutureBuilder<List<String>>(
            keyPrefix: 'groups',
            errorMessage: 'Could not load your groups.',
            future: failing.future,
            onRetry: () => retries++,
            builder: (_, data, __) => Text(data.join()),
          ),
        ),
      ));
      failing.completeError(Exception('dropped'));
      await tester.pump();
      expect(find.byKey(const Key('groups-retry')), findsOneWidget);
      await tester.pump(const Duration(seconds: 3));
      expect(retries, 1, reason: 'retried automatically once');
      await tester.tap(find.byKey(const Key('groups-retry')));
      expect(retries, 2);
    });

    testWidgets('a failed refresh keeps the last list with a "Couldn\'t refresh" bar', (tester) async {
      Widget build(Future<List<String>> f) => MaterialApp(
            home: Scaffold(
              body: ResilientFutureBuilder<List<String>>(
                keyPrefix: 'groups',
                errorMessage: 'x',
                future: f,
                onRetry: () {},
                builder: (_, data, stale) => Column(children: [if (stale != null) stale, Text(data.join(','))]),
              ),
            ),
          );
      await tester.pumpWidget(build(Future.value(['Ward 5', 'ICU'])));
      await tester.pump();
      expect(find.text('Ward 5,ICU'), findsOneWidget);
      final failing = Completer<List<String>>();
      await tester.pumpWidget(build(failing.future));
      failing.completeError(Exception('dropped'));
      await tester.pump();
      await tester.pump();
      expect(find.text('Ward 5,ICU'), findsOneWidget);
      expect(find.byKey(const Key('groups-stale-bar')), findsOneWidget);
      await tester.pump(const Duration(seconds: 3));
    });
  });

  group('item 5: group / Needl notifications are not removed on arrival', () {
    setUp(() => SharedPreferences.setMockInitialValues({}));

    Future<void> seed(String channelId, DateTime at) async {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString('vocle_notif_lines_$channelId', jsonEncode([
        {'text': 'line', 'at': at.millisecondsSinceEpoch},
      ]));
    }

    test('a just-arrived message survives an unread list that predates it', () async {
      final now = DateTime(2026, 12, 14, 9);
      await seed('group-new', now.subtract(const Duration(seconds: 20)));
      await seed('read-old', now.subtract(const Duration(minutes: 30)));
      await GroupedMessageNotification.pruneRead(const {}, now: now);
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getString('vocle_notif_lines_group-new'), isNotNull, reason: 'fresh push kept');
      expect(prefs.getString('vocle_notif_lines_read-old'), isNull, reason: 'read elsewhere → forgotten');
    });

    test('Mark all read clears even fresh entries', () async {
      final now = DateTime.now();
      await seed('group-new', now);
      await GroupedMessageNotification.pruneRead(const {}, now: now.add(GroupedMessageNotification.freshFor));
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getString('vocle_notif_lines_group-new'), isNull);
    });
  });

  group('item 2: voice assistant understands the field phrasings', () {
    const mathi = VoiceTarget(id: 'p:m', name: 'Dr Mathiharan');
    const bala = VoiceTarget(id: 'p:b', name: 'Dr Bala Murugan');
    const harini = VoiceTarget(id: 'p:h', name: 'Dr Harini');
    const parser = VoiceCommandParser(VoiceDirectory(people: [mathi, bala, harini]));

    test('"send Hi message to Mati Haran" → message "Hi" to Dr Mathiharan', () {
      final a = parser.parse('send Hi message to Mati Haran').actions.single as SendMessageAction;
      expect(a.to, mathi);
      expect(a.text, 'Hi');
    });

    test('"hello send hi to Mathiharan" → the opener is ignored', () {
      final a = parser.parse('hello send hi to Mathiharan').actions.single as SendMessageAction;
      expect(a.to, mathi);
      expect(a.text, 'Hi');
    });

    test('"hello send hi to Motihari" → asks, suggesting Dr Mathiharan (never auto-picked)', () {
      final q = parser.parse('hello send hi to Motihari').actions.single as ClarifyAction;
      expect(q.unmatched, isTrue);
      expect(q.choices, isEmpty, reason: 'FR-AST-16: no automatic choice');
      expect(q.suggestions, [mathi]);
      final rebuilt = q.rebuild!(mathi) as SendMessageAction;
      expect(rebuilt.text, 'Hi');
    });

    test('other phrasings: "say good morning to Bala", "send a message to Bala", "can you tell Bala bed 7 is stable"', () {
      final say = parser.parse('say good morning to Bala').actions.single as SendMessageAction;
      expect((say.to, say.text), (bala, 'Good morning'));
      expect((parser.parse('send a message to Bala').actions.single as OpenChatAction).to, bala);
      final tell = parser.parse('can you tell Bala bed 7 is stable').actions.single as SendMessageAction;
      expect((tell.to, tell.text), (bala, 'Bed 7 is stable'));
    });

    test('a name that sounds like nobody still gets no suggestions', () {
      final q = parser.parse('tell Rahul that bed 4 is stable').actions.single as ClarifyAction;
      expect(q.suggestions, isEmpty);
      expect(q.choices, isEmpty);
    });
  });

  group('item 4: crash reports', () {
    tearDown(() => CrashReporter.instance.resetForTest());

    test('one report per distinct error, queued until sending is possible', () async {
      final sent = <Map<String, Object?>>[];
      final r = CrashReporter.instance..resetForTest();
      r.record(StateError('boom'), StackTrace.current);
      expect(sent, isEmpty);
      r
        ..appVersion = (() => '1.0.0+39')
        ..currentScreen = (() => '/messages')
        ..send = ((report) async => sent.add(report))
        ..flush();
      expect(sent, hasLength(1));
      final st = StackTrace.current;
      r
        ..record(ArgumentError('x'), st)
        ..record(ArgumentError('x'), st);
      expect(sent, hasLength(2), reason: 'same error twice → once');
      expect(sent.last['screen'], '/messages');
      expect(sent.last['appVersion'], '1.0.0+39');
      expect((sent.last['message']! as String), contains('ArgumentError'));
    });
  });

  group('item 7: calls', () {
    test('call pushes ring / stop ringing and are never shown as chat lines', () async {
      expect(await CallNotification.handlePush({'type': 'new_message', 'channelId': 'c1'}), isFalse);
      Map<String, dynamic>? rang;
      CallNotification.onPush = (d) => rang = d;
      expect(await CallNotification.handlePush({'type': 'call_incoming', 'callId': 'k1'}, foreground: true), isTrue);
      expect(rang?['callId'], 'k1');
      String? stopped;
      CallNotification.onCancelled = (id) => stopped = id;
      expect(await CallNotification.handlePush({'type': 'call_cancelled', 'callId': 'k1'}), isTrue);
      expect(stopped, 'k1');
      CallNotification.onPush = null;
      CallNotification.onCancelled = null;
    });

    test('a tapped ringing notification waits until the app is ready', () {
      CallNotification.onOpen = null;
      CallNotification.open({'callId': 'k2'}, accept: true);
      String? opened;
      bool? accepted;
      CallNotification.onOpen = (d, {required bool accept}) {
        opened = d['callId'] as String?;
        accepted = accept;
      };
      expect((opened, accepted), ('k2', true));
      CallNotification.onOpen = null;
    });

    testWidgets('incoming call screen: caller, "Incoming video call", Answer / Decline; back is blocked', (tester) async {
      CallController.instance.debugSetSession(CallSession(
        callId: 'k3',
        channelId: 'c1',
        peerId: 'p1',
        peerName: 'Dr Bala',
        video: true,
        outgoing: false,
        phase: CallPhase.ringingIn,
      ));
      await tester.pumpWidget(const MaterialApp(home: CallPage()));
      expect(find.text('Dr Bala'), findsOneWidget);
      expect(find.text('Incoming video call'), findsOneWidget);
      expect(find.byKey(const Key('call-answer')), findsOneWidget);
      expect(find.byKey(const Key('call-decline')), findsOneWidget);
      final scope = tester.widget<PopScope<dynamic>>(find.byWidgetPredicate((w) => w is PopScope));
      expect(scope.canPop, isFalse);
      CallController.instance.debugSetSession(null);
      await tester.pump();
    });

    testWidgets('in a voice call: timer, Mute / Speaker / End, no camera buttons', (tester) async {
      final s = CallSession(
        callId: 'k4',
        channelId: 'c1',
        peerId: 'p1',
        peerName: 'Dr Asha',
        video: false,
        outgoing: true,
        phase: CallPhase.connected,
      )..connectedAt = DateTime.now().subtract(const Duration(seconds: 75));
      CallController.instance.debugSetSession(s);
      await tester.pumpWidget(const MaterialApp(home: CallPage()));
      expect(find.text('1:15'), findsOneWidget);
      expect(find.byKey(const Key('call-mute')), findsOneWidget);
      expect(find.byKey(const Key('call-speaker')), findsOneWidget);
      expect(find.byKey(const Key('call-hangup')), findsOneWidget);
      expect(find.byKey(const Key('call-camera')), findsNothing);
      CallController.instance.debugSetSession(null);
      await tester.pump();
    });
  });
}
