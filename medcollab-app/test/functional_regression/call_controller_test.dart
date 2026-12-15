import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medcollab_app/core/network/api_client.dart';
import 'package:medcollab_app/core/network/api_response.dart';
import 'package:medcollab_app/core/storage/secure_storage_service.dart';
import 'package:medcollab_app/features/calls/call_controller.dart';
import 'package:medcollab_app/features/calls/call_page.dart';

import 'fakes/chat_fakes.dart';

const _rtc = MethodChannel('FlutterWebRTC.Method');
const _window = MethodChannel('vocle/call_window');
const _peerName = 'Doctor B';
const _channelId = 'synthetic-channel';
const _callerId = 'B';

class _CallApi extends ApiClient {
  _CallApi() : super(storage: SecureStorageService());

  @override
  Future<ApiResponse<T>> get<T>(
    String path, {
    Map<String, dynamic>? queryParameters,
    T Function(Map<String, dynamic>)? parser,
    Options? options,
  }) async {
    expect(path, '/api/calls/ice-servers');
    return ApiResponse(
        success: true,
        message: 'Synthetic ICE discovery',
        data: parser!({'iceServers': <Map<String, dynamic>>[]}));
  }
}

class _CallSocket extends FakeSocketClient {
  final calls = <(String, Map<String, dynamic>)>[];
  Map<String, dynamic> invitation = {'ok': true, 'callId': 'outgoing-call'};

  @override
  Future<Map<String, dynamic>> emitWithAck(
    String event,
    Map<String, dynamic> payload, {
    Duration timeout = const Duration(seconds: 10),
    Duration connectWait = const Duration(seconds: 8),
  }) async {
    calls.add((event, Map.of(payload)));
    return event == 'call:invite' ? invitation : {'ok': true};
  }

  void incoming(String id, {bool video = false}) {
    emitEvent('call:incoming', {
      'callId': id,
      'channelId': _channelId,
      'from': {'id': _callerId, 'name': _peerName},
      'kind': video ? 'video' : 'audio',
    });
  }
}

class _CallHarness {
  _CallHarness(this.t);

  final WidgetTester t;
  final CallController controller = CallController.instance;
  final _CallSocket socket = _CallSocket();
  final navigator = GlobalKey<NavigatorState>();
  final rtc = <MethodCall>[];
  final windows = <MethodCall>[];
  final subscriptions = <(String, String)>[];
  final eventChannels = <MethodChannel>[];
  bool denyMedia = false;
  int captures = 0;
  int renderers = 0;
  int peers = 0;

  TestDefaultBinaryMessenger get messenger => t.binding.defaultBinaryMessenger;

  void events(String name) {
    final channel = MethodChannel(name);
    messenger.setMockMethodCallHandler(channel, (call) async {
      subscriptions.add((name, call.method));
      return null;
    });
    eventChannels.add(channel);
  }

  Iterable<Map<Object?, Object?>> requests(String method) => rtc
      .where((call) => call.method == method)
      .map((call) => call.arguments as Map<Object?, Object?>);

  Future<void> mount() async {
    messenger.setMockMethodCallHandler(_rtc, (call) async {
      rtc.add(call);
      final arguments = call.arguments as Map?;
      switch (call.method) {
        case 'getUserMedia':
          captures++;
          if (denyMedia) throw PlatformException(code: 'NotAllowedError');
          final constraints = arguments!['constraints'] as Map;
          return _stream('local-$captures',
              video: constraints['video'] != false);
        case 'createVideoRenderer':
          final texture = ++renderers;
          events('FlutterWebRTC/Texture$texture');
          return {'textureId': texture};
        case 'createPeerConnection':
          final peer = 'peer-${++peers}';
          events('FlutterWebRTC/peerConnectionEvent$peer');
          return {'peerConnectionId': peer};
        case 'addTrack':
          return {
            'senderId': arguments!['trackId'],
            'ownsTrack': false,
            'track': <String, Object>{},
            'rtpParameters': {
              'encodings': [],
              'headerExtensions': [],
              'codecs': [],
              'rtcp': {'reducedSize': true},
            },
          };
        case 'createAnswer':
          return {'type': 'answer', 'sdp': 'synthetic answer'};
        case 'createOffer':
          return {'type': 'offer', 'sdp': 'synthetic offer'};
        case 'initialize':
        case 'setRemoteDescription':
        case 'setLocalDescription':
        case 'addCandidate':
        case 'videoRendererSetSrcObject':
        case 'videoRendererDispose':
        case 'trackDispose':
        case 'streamDispose':
        case 'peerConnectionClose':
        case 'mediaStreamTrackSetEnable':
        case 'enableSpeakerphone':
          return null;
        default:
          throw StateError('Unexpected test WebRTC method ${call.method}');
      }
    });
    messenger.setMockMethodCallHandler(_window, (call) async {
      windows.add(call);
      return null;
    });
    final originalBuilder = CallController.pageBuilder;
    controller.debugSetSession(null);
    CallController.pageBuilder = CallPage.new;
    addTearDown(() async {
      if (controller.inCall) await controller.hangUp();
      await t.pump(const Duration(seconds: 2));
      await t.pumpWidget(const SizedBox.shrink());
      await t.pump();
      await socket.disposeFake();
      t.binding.removeObserver(controller);
      for (final channel in [_rtc, _window, ...eventChannels]) {
        messenger.setMockMethodCallHandler(channel, null);
      }
      CallController.pageBuilder = originalBuilder;
    });
    await t.pumpWidget(MaterialApp(
        navigatorKey: navigator,
        home: const Scaffold(body: Text('Test call host'))));
    controller.attach(
        socket: socket,
        api: _CallApi(),
        navigator: navigator,
        myUserId: () => 'A');
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
  }

  Map<String, Object> _track(String id, String kind) => {
        'id': id,
        'label': id,
        'kind': kind,
        'enabled': true,
        'remote': false,
        'settings': <String, Object>{},
      };

  Map<String, Object> _stream(String id, {required bool video}) => {
        'streamId': id,
        'audioTracks': [_track('$id-mic', 'audio')],
        'videoTracks': [if (video) _track('$id-cam', 'video')],
      };

  Future<String?> start({bool video = true}) => controller.startCall(
      channelId: _channelId,
      peerId: _callerId,
      peerName: _peerName,
      video: video);

  DateTime acceptOutgoing() {
    socket.emitEvent('call:accepted', {'callId': controller.session!.callId});
    return t.binding.clock.now();
  }

  void signal(Map<String, dynamic> data) => socket.emitEvent('call:signal', {
        'callId': controller.session!.callId,
        'data': data,
      });

  Future<DateTime> ice(String state) async {
    final time = t.binding.clock.now();
    await messenger.handlePlatformMessage(
        'FlutterWebRTC/peerConnectionEventpeer-$peers',
        const StandardMethodCodec().encodeSuccessEnvelope({
          'event': 'iceConnectionState',
          'state': state,
        }),
        (_) {});
    await t.pump();
    return time;
  }

  Future<void> advanceTo(DateTime time) =>
      t.pump(time.difference(t.binding.clock.now()));
}

void main() {
  testWidgets(
      'FR-CALL-10 denied media sends no invite or accept and permits retry',
      (tester) async {
    final h = _CallHarness(tester);
    await h.mount();
    h.denyMedia = true;
    final outgoing = await h.start();
    expect(outgoing, contains('camera and microphone'));
    expect(outgoing, contains('Settings'));
    expect(h.socket.calls, isEmpty);
    expect(h.controller.inCall, isFalse);
    expect(h.renderers, 0);
    expect(h.controller.localRenderer, isNull);
    expect(h.controller.remoteRenderer, isNull);

    h.socket.incoming('denied-answer');
    await tester.pumpAndSettle();
    await h.controller.answer();
    await tester.pumpAndSettle();
    expect(h.socket.calls.map((call) => call.$1), ['call:decline']);
    expect(h.socket.calls.single.$2, {'callId': 'denied-answer'});
    expect(find.textContaining('needs the microphone'), findsOneWidget);
    expect(find.textContaining('Settings'), findsOneWidget);
    expect(h.controller.inCall, isFalse);
    expect(h.renderers, 0);
    expect(h.controller.localRenderer, isNull);
    expect(h.controller.remoteRenderer, isNull);
    await tester.pump(const Duration(milliseconds: 1400));
    await tester.pumpAndSettle();

    h.denyMedia = false;
    expect(await h.start(), isNull);
    await tester.pumpAndSettle();
    expect(h.socket.calls.last.$1, 'call:invite');
    expect(h.socket.calls.last.$2, {'channelId': _channelId, 'kind': 'video'});
    expect(
        h.socket.calls.where((call) => call.$1 == 'call:invite'), hasLength(1));
    expect(h.captures, 3);
    final constraints = h.requests('getUserMedia').last['constraints'] as Map;
    expect(constraints['audio'], isA<Map>());
    expect(constraints['video'], containsPair('facingMode', 'user'));
    expect(
        h.controller.localRenderer!.srcObject!
            .getTracks()
            .map((track) => track.id),
        unorderedEquals(['local-3-mic', 'local-3-cam']));
    expect(h.renderers, 2);
    expect(h.controller.session!.phase, CallPhase.ringingOut);
    await h.controller.hangUp();
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();
    expect(find.byType(CallPage), findsNothing);
  });

  testWidgets(
      'FR-CALL-11 negotiation queues ICE and enforces connection deadlines',
      (tester) async {
    final h = _CallHarness(tester);
    await h.mount();
    h.socket.invitation = {'ok': false, 'code': 'offline'};
    expect(await h.start(), contains('Check your internet'));
    await tester.pumpAndSettle();
    expect(h.controller.inCall, isFalse);
    expect(h.controller.localRenderer, isNull);
    expect(h.controller.remoteRenderer, isNull);
    expect(h.requests('trackDispose').map((call) => call['trackId']),
        unorderedEquals(['local-1-mic', 'local-1-cam']));

    h.socket.invitation = {'ok': true, 'callId': 'connect-timeout'};
    expect(await h.start(video: false), isNull);
    await tester.pumpAndSettle();
    final accepted = h.acceptOutgoing();
    await tester.pumpAndSettle();
    expect(h.controller.session!.phase, CallPhase.connecting);
    expect(h.peers, 1);
    h.signal({
      'candidate': {
        'candidate': 'candidate:early',
        'sdpMid': '0',
        'sdpMLineIndex': 0
      }
    });
    await tester.pumpAndSettle();
    expect(h.requests('addCandidate'), isEmpty);
    h.signal({
      'description': {'sdp': 'synthetic offer', 'type': 'offer'}
    });
    await tester.pumpAndSettle();
    expect(
        h.rtc.map((call) => call.method).where((method) => [
              'setRemoteDescription',
              'addCandidate',
              'createAnswer'
            ].contains(method)),
        ['setRemoteDescription', 'addCandidate', 'createAnswer']);
    expect(h.socket.calls.last.$1, 'call:signal');
    expect(h.socket.calls.last.$2, {
      'callId': 'connect-timeout',
      'data': {
        'description': {'type': 'answer', 'sdp': 'synthetic answer'}
      },
    });
    await h.advanceTo(accepted.add(const Duration(milliseconds: 29999)));
    expect(h.controller.session!.phase, CallPhase.connecting);
    await tester.pump(const Duration(milliseconds: 1));
    expect(h.controller.session!.phase, CallPhase.ended);
    expect(h.controller.session!.endMessage, contains('Could not connect'));
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();

    Future<void> connectCall(String id) async {
      h.socket.invitation = {'ok': true, 'callId': id};
      expect(await h.start(video: false), isNull);
      await tester.pumpAndSettle();
      h.acceptOutgoing();
      await tester.pumpAndSettle();
      await h.ice('connected');
      expect(h.controller.session!.phase, CallPhase.connected);
    }

    await connectCall('disconnect-timeout');
    final recovered = await h.ice('disconnected');
    await h.advanceTo(recovered.add(const Duration(seconds: 11)));
    await h.ice('connected');
    await tester.pump(const Duration(seconds: 2));
    expect(h.controller.session!.phase, CallPhase.connected);
    final dropped = await h.ice('disconnected');
    await h.advanceTo(dropped.add(const Duration(milliseconds: 11999)));
    expect(h.controller.session!.phase, CallPhase.connected);
    await tester.pump(const Duration(milliseconds: 1));
    expect(h.controller.session!.phase, CallPhase.ended);
    expect(h.controller.session!.endMessage, contains('connection lost'));
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();

    await connectCall('ice-failed');
    await h.ice('failed');
    expect(h.controller.session!.phase, CallPhase.ended);
    expect(h.controller.localRenderer, isNull);
    expect(h.controller.remoteRenderer, isNull);
    expect(
        h.socket.calls
            .where((call) => call.$1 == 'call:end')
            .map((call) => call.$2),
        [
          {'callId': 'connect-timeout', 'reason': 'failed'},
          {'callId': 'disconnect-timeout', 'reason': 'failed'},
          {'callId': 'ice-failed', 'reason': 'failed'},
        ]);
    expect(
        h.requests('trackDispose').map((call) => call['trackId']),
        unorderedEquals([
          'local-1-mic',
          'local-1-cam',
          'local-2-mic',
          'local-3-mic',
          'local-4-mic'
        ]));
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();
  });

  testWidgets(
      'FR-CALL-23 immediate redial keeps the next session and releases both calls',
      (tester) async {
    final h = _CallHarness(tester);
    await h.mount();
    Future<void> connectCall(String id) async {
      h.socket.invitation = {'ok': true, 'callId': id};
      expect(await h.start(), isNull);
      await tester.pumpAndSettle();
      h.acceptOutgoing();
      await tester.pumpAndSettle();
      await h.ice('connected');
      expect(h.controller.session!.phase, CallPhase.connected);
    }

    await connectCall('first-call');
    h.signal({
      'candidate': {
        'candidate': 'candidate:first-only',
        'sdpMid': '0',
        'sdpMLineIndex': 0
      }
    });
    await tester.pump();
    expect(h.requests('addCandidate'), isEmpty);
    final firstEnd = tester.binding.clock.now();
    await h.controller.hangUp();
    await tester.pump();
    expect(h.controller.session!.phase, CallPhase.ended);
    expect(
        h.requests('peerConnectionClose').single['peerConnectionId'], 'peer-1');

    await connectCall('second-call');
    expect(tester.binding.clock.now().difference(firstEnd),
        lessThan(const Duration(milliseconds: 1400)));
    h.socket
        .emitEvent('call:ended', {'callId': 'first-call', 'reason': 'hangup'});
    h.signal({
      'description': {'type': 'offer', 'sdp': 'synthetic second offer'}
    });
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 1500));
    expect(find.byType(CallPage), findsOneWidget);
    expect(h.controller.session!.callId, 'second-call');
    expect(h.controller.session!.phase, CallPhase.connected);
    expect(h.requests('addCandidate'), isEmpty);

    await h.controller.hangUp();
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();
    expect(find.byType(CallPage), findsNothing);
    expect(h.controller.session, isNull);
    expect(h.controller.inCall, isFalse);
    expect(h.controller.elapsed, Duration.zero);
    expect(h.controller.localRenderer, isNull);
    expect(h.controller.remoteRenderer, isNull);
    expect(
        h.requests('trackDispose').map((call) => call['trackId']),
        unorderedEquals(
            ['local-1-mic', 'local-1-cam', 'local-2-mic', 'local-2-cam']));
    expect(
        h
            .requests('peerConnectionClose')
            .map((call) => call['peerConnectionId']),
        ['peer-1', 'peer-2']);
    // The plugin waits for the platform event subscription to cancel.
    await tester.runAsync(() => Future<void>.delayed(Duration.zero));
    await tester.pump();
    expect(h.requests('videoRendererDispose').map((call) => call['textureId']),
        unorderedEquals([1, 2, 3, 4]),
        reason:
            'WebRTC calls: ${h.rtc.map((entry) => entry.method)}; subscriptions: ${h.subscriptions}');
    expect(
        h.windows
            .where((call) => call.method == 'setCallMode')
            .map((call) => call.arguments),
        [
          {'on': true},
          {'on': false},
          {'on': true},
          {'on': false}
        ]);
    expect(
        h.socket.calls
            .where((call) => call.$1 == 'call:end')
            .map((call) => call.$2),
        [
          {'callId': 'first-call'},
          {'callId': 'second-call'}
        ]);
  });
}
