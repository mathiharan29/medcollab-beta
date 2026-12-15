import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medcollab_app/core/di/app_dependencies.dart';
import 'package:medcollab_app/core/network/api_client.dart';
import 'package:medcollab_app/core/network/api_response.dart';
import 'package:medcollab_app/core/presence/presence_cubit.dart';
import 'package:medcollab_app/core/storage/draft_message_service.dart';
import 'package:medcollab_app/core/storage/secure_storage_service.dart';
import 'package:medcollab_app/features/auth/data/models/user_model.dart';
import 'package:medcollab_app/features/auth/data/repositories/auth_repository.dart';
import 'package:medcollab_app/features/auth/data/repositories/user_repository.dart';
import 'package:medcollab_app/features/auth/presentation/bloc/auth_bloc.dart';
import 'package:medcollab_app/features/auth/presentation/bloc/auth_state.dart';
import 'package:medcollab_app/features/calls/call_controller.dart';
import 'package:medcollab_app/features/calls/call_page.dart';
import 'package:medcollab_app/features/channels/data/repositories/channel_repository.dart';
import 'package:medcollab_app/features/media/data/repositories/media_repository.dart';
import 'package:medcollab_app/features/members/data/repositories/member_repository.dart';
import 'package:medcollab_app/features/messages/presentation/pages/channel_chat_page.dart';
import 'package:medcollab_app/features/notifications/data/repositories/notification_repository.dart';
import 'package:medcollab_app/features/notifications/presentation/cubit/notification_badge_cubit.dart';
import 'package:medcollab_app/features/spaces/data/models/channel_model.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fakes/chat_fakes.dart';

const _rtc = MethodChannel('FlutterWebRTC.Method');
const _window = MethodChannel('vocle/call_window');
const _peerName = 'Doctor B';
const _channelId = 'synthetic-channel';
const _callerId = 'B';

class _CallApi extends ApiClient {
  _CallApi() : super(storage: SecureStorageService());
  final responses = <String, Map<String, dynamic>>{
    '/api/calls/ice-servers': {'iceServers': <Map<String, dynamic>>[]},
  };

  @override
  Future<ApiResponse<T>> get<T>(
    String path, {
    Map<String, dynamic>? queryParameters,
    T Function(Map<String, dynamic>)? parser,
    Options? options,
  }) async {
    final data = responses[path];
    if (data == null) throw StateError('Unexpected call-test GET $path');
    return ApiResponse(
        success: true, message: 'Synthetic call response', data: parser!(data));
  }
}

class _SignedIn extends AuthBloc {
  _SignedIn(_CallApi api, _CallSocket socket)
      : super(
          authRepository: AuthRepository(
              apiClient: api,
              storage: SecureStorageService(),
              socketClient: socket),
          userRepository: UserRepository(apiClient: api),
        );

  @override
  AuthState get state =>
      const AuthState(user: UserModel(id: 'A', name: 'Doctor A'));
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
  final _CallApi api = _CallApi();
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

  Future<void> mount({Widget? home}) async {
    events('FlutterWebRTC.Event');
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
        case 'mediaStreamTrackSwitchCamera':
          return true;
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
        home: home ?? const Scaffold(body: Text('Test call host'))));
    controller.attach(
        socket: socket, api: api, navigator: navigator, myUserId: () => 'A');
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
    await _peerEvent({'event': 'iceConnectionState', 'state': state});
    return time;
  }

  Future<void> showRemoteVideo() async {
    final track = _track('remote-camera', 'video');
    await _peerEvent({
      'event': 'onTrack',
      'track': track,
      'streams': [
        {
          'streamId': 'remote-stream',
          'ownerTag': 'peer-$peers',
          'audioTracks': [],
          'videoTracks': [track],
        }
      ],
      'receiver': {
        'receiverId': 'remote-receiver',
        'track': track,
        'rtpParameters': {
          'encodings': [],
          'headerExtensions': [],
          'codecs': [],
          'rtcp': {'reducedSize': true},
        },
      },
    });
  }

  Future<void> _peerEvent(Map<String, Object> data) async {
    await messenger.handlePlatformMessage(
        'FlutterWebRTC/peerConnectionEventpeer-$peers',
        const StandardMethodCodec().encodeSuccessEnvelope(data),
        (_) {});
    await t.pump();
  }

  Future<void> advanceTo(DateTime time) =>
      t.pump(time.difference(t.binding.clock.now()));
}

void main() {
  testWidgets(
      'FR-CALL-02 an eligible chat opens video and controls real mock tracks',
      (tester) async {
    final h = _CallHarness(tester);
    SharedPreferences.setMockInitialValues({});
    const a = {'_id': 'A', 'name': 'Doctor A'};
    const b = {'_id': _callerId, 'name': _peerName};
    const c = {'_id': 'C', 'name': 'Doctor C'};
    Map<String, dynamic> channel(String id) => {
          '_id': id,
          'name': id,
          'type': 'direct',
          'isNeedl': id == 'needl',
          'members': [a, if (id != 'notes') b, if (id == 'needl') c],
          if (id != 'notes') 'peer': b,
        };
    for (final id in ['notes', 'needl', _channelId]) {
      h.api.responses['/api/channels/$id/members'] = {
        'members': channel(id)['members']
      };
      h.api.responses['/api/channels/$id'] = {
        'channel': channel(id),
        'pinnedMessages': []
      };
    }
    final auth = _SignedIn(h.api, h.socket);
    final presence = PresenceCubit(socketClient: h.socket);
    final notificationRepo = NotificationRepository(apiClient: h.api);
    final badge = NotificationBadgeCubit(
        repository: notificationRepo, socketClient: h.socket);
    final deps = AppDependencies.instance;
    deps.authBloc = auth;
    deps.socketClient = h.socket;
    deps.channelRepository = ChannelRepository(apiClient: h.api);
    deps.memberRepository = MemberRepository(apiClient: h.api);
    deps.messageRepository = FakeMessageRepository();
    deps.mediaRepository = MediaRepository(apiClient: h.api);
    deps.notificationRepository = notificationRepo;
    deps.notificationBadgeCubit = badge;
    deps.draftMessageService = DraftMessageService();
    final selected = ValueNotifier('notes');
    const recorder = MethodChannel('com.llfbandit.record/messages');
    h.messenger.setMockMethodCallHandler(recorder, (call) async {
      if (call.method == 'create') {
        final id = (call.arguments as Map)['recorderId'];
        h.events('com.llfbandit.record/events/$id');
      }
      return null;
    });
    addTearDown(() async {
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      h.messenger.setMockMethodCallHandler(recorder, null);
      selected.dispose();
      await badge.close();
      await presence.close();
      await auth.close();
    });
    await h.mount(
        home: MultiBlocProvider(
      providers: [
        BlocProvider<AuthBloc>.value(value: auth),
        BlocProvider<PresenceCubit>.value(value: presence),
      ],
      child: ValueListenableBuilder<String>(
        valueListenable: selected,
        builder: (_, id, __) => ChannelChatPage(
          key: ValueKey(id),
          channelId: id,
          channel: ChannelModel.fromJson(channel(id)),
        ),
      ),
    ));
    await tester.pumpAndSettle();
    Finder button(String key) => find.byKey(Key('call-$key'));
    final video = button('video'), audio = button('voice');
    expect(video, findsNothing);
    expect(audio, findsNothing);
    selected.value = 'needl';
    await tester.pumpAndSettle();
    expect(video, findsNothing);
    expect(audio, findsNothing);
    selected.value = _channelId;
    await tester.pumpAndSettle();
    expect(video, findsOneWidget);
    expect(audio, findsOneWidget);
    await tester.tap(video);
    await tester.tap(video);
    await tester.pumpAndSettle();
    final invites = h.socket.calls.where((call) => call.$1 == 'call:invite');
    expect(invites.map((call) => call.$2), [
      {'channelId': _channelId, 'kind': 'video'}
    ]);
    expect(tester.widget<Text>(button('peer-name')).data, _peerName);
    expect(h.controller.session!.peerId, _callerId);
    expect(h.controller.session!.speakerOn, isTrue);
    h.acceptOutgoing();
    await tester.pumpAndSettle();
    await h.showRemoteVideo();
    await h.ice('connected');
    expect(button('remote-video'), findsOneWidget);
    expect(h.controller.remoteRenderer!.srcObject!.id, 'remote-stream');
    expect(tester.widget<Text>(button('status')).data, '0:00');
    await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 1050)));
    await tester.pump(const Duration(seconds: 1));
    expect(tester.widget<Text>(button('status')).data, '0:01');

    final stream = h.controller.localRenderer!.srcObject!;
    final mic = stream.getAudioTracks().single;
    final camera = stream.getVideoTracks().single;
    await tester.tap(button('mute'));
    await tester.pumpAndSettle();
    expect([mic.enabled, camera.enabled], [false, true]);
    await tester.tap(button('camera'));
    await tester.pumpAndSettle();
    expect([mic.enabled, camera.enabled], [false, false]);
    expect(button('local-video'), findsNothing);
    await tester.tap(button('flip'));
    await tester.pumpAndSettle();
    expect(h.controller.session!.frontCamera, isFalse);
    expect(
        h
            .requests('mediaStreamTrackSwitchCamera')
            .map((call) => call['trackId']),
        [camera.id]);
    await tester.tap(button('speaker'));
    await tester.pumpAndSettle();
    expect(h.controller.session!.speakerOn, isFalse);
    await tester.tap(button('mute'));
    await tester.tap(button('camera'));
    await tester.tap(button('speaker'));
    await tester.pumpAndSettle();
    expect([mic.enabled, camera.enabled], [true, true]);
    expect(h.requests('enableSpeakerphone').map((call) => call['enable']),
        [true, false, true]);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byType(CallPage), findsOneWidget);
    await tester.tap(button('hangup'));
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();

    h.socket.invitation = {'ok': true, 'callId': 'audio-call'};
    await tester.tap(audio);
    await tester.pumpAndSettle();
    expect(button('camera'), findsNothing);
    expect(button('flip'), findsNothing);
    expect(h.socket.calls.where((call) => call.$1 == 'call:invite').last.$2,
        {'channelId': _channelId, 'kind': 'audio'});
    await tester.tap(button('hangup'));
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();
  });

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
