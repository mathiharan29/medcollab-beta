import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:medcollab_app/core/network/api_client.dart';
import 'package:medcollab_app/core/notifications/call_notification.dart';
import 'package:medcollab_app/core/socket/socket_client.dart';

/// Where a call is.
enum CallPhase { ringingOut, ringingIn, connecting, connected, ended }

/// One voice / video call on this phone (beta 12-14, item 7).
class CallSession {
  CallSession({
    required this.callId,
    required this.channelId,
    required this.peerId,
    required this.peerName,
    required this.video,
    required this.outgoing,
    this.peerAvatarUrl,
    required this.phase,
  });

  String callId;
  final String channelId;
  final String peerId;
  final String peerName;
  final String? peerAvatarUrl;
  final bool video;
  final bool outgoing;
  CallPhase phase;
  DateTime? connectedAt;
  String? endMessage;
  bool muted = false;
  bool speakerOn = false;
  bool cameraOff = false;
  bool frontCamera = true;
  bool remoteVideo = false;
}

/// Runs calls: rings, answers, connects the phones (WebRTC, media goes
/// phone to phone) and hangs up. Server flow: medcollab-backend
/// features/calls/call.service.js. The callee makes the WebRTC offer once it
/// has answered (its connection is certainly live then).
class CallController extends ChangeNotifier with WidgetsBindingObserver {
  CallController._();
  static final CallController instance = CallController._();

  SocketClient? _socket;
  ApiClient? _api;
  GlobalKey<NavigatorState>? _navigator;
  String Function()? _myId;
  final _subs = <StreamSubscription<Object?>>[];

  CallSession? session;
  RTCPeerConnection? _pc;
  MediaStream? _local;
  RTCVideoRenderer? localRenderer;
  RTCVideoRenderer? remoteRenderer;
  final _pendingSignals = <Map<String, dynamic>>[];
  final _pendingCandidates = <RTCIceCandidate>[];
  bool _remoteSet = false;
  bool _pageOpen = false;
  Timer? _connectTimer;
  Timer? _disconnectTimer;
  Timer? _ticker;
  List<Map<String, dynamic>>? _iceServers;
  DateTime? _iceFetchedAt;

  static const _window = MethodChannel('vocle/call_window');

  /// Elapsed time of a connected call, for the page (ticks every second).
  Duration get elapsed {
    final at = session?.connectedAt;
    return at == null ? Duration.zero : DateTime.now().difference(at);
  }

  bool get inCall => session != null && session!.phase != CallPhase.ended;

  void attach({
    required SocketClient socket,
    required ApiClient api,
    required GlobalKey<NavigatorState> navigator,
    required String Function() myUserId,
  }) {
    _socket = socket;
    _api = api;
    _navigator = navigator;
    _myId = myUserId;
    WidgetsBinding.instance
      ..removeObserver(this)
      ..addObserver(this);
    for (final s in _subs) {
      unawaited(s.cancel());
    }
    _subs
      ..clear()
      ..add(socket.onMapEvent('call:incoming').listen(_onIncoming))
      ..add(socket.onMapEvent('call:accepted').listen(_onAccepted))
      ..add(socket.onMapEvent('call:signal').listen(_onSignal))
      ..add(socket.onMapEvent('call:ended').listen(_onEnded))
      ..add(socket.onMapEvent('call:answered_elsewhere').listen(_onAnsweredElsewhere));
    CallNotification.onPush = _onIncoming;
    CallNotification.onCancelled = (id) {
      final s = session;
      if (s != null && s.callId == id && s.phase == CallPhase.ringingIn) {
        _finish('Call ended');
      }
    };
    CallNotification.onOpen = (data, {required bool accept}) => unawaited(_openFromNotification(data, accept: accept));
  }

  /// Vocle left the screen while ringing: the app may be frozen soon, so the
  /// in-app ringtone stops and the ringing notification (which the system
  /// keeps alive and times out) takes over.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final s = session;
    if (s == null || s.phase != CallPhase.ringingIn) return;
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      unawaited(_ring(false));
      unawaited(CallNotification.showIncoming({
        'callId': s.callId,
        'channelId': s.channelId,
        'kind': s.video ? 'video' : 'audio',
        'callerName': s.peerName,
        'callerId': s.peerId,
        'expiresAt': _ringingUntil?.millisecondsSinceEpoch,
      }));
    }
  }

  DateTime? _ringingUntil;

  // ── Outgoing ──────────────────────────────────────────────────────────
  /// Starts a call to the other person of a 1:1 chat. Returns an error
  /// message to show, or null when the call is ringing.
  Future<String?> startCall({
    required String channelId,
    required String peerId,
    required String peerName,
    String? peerAvatarUrl,
    required bool video,
  }) async {
    if (inCall) return 'You are already in a call';
    final s = CallSession(
      callId: '',
      channelId: channelId,
      peerId: peerId,
      peerName: peerName,
      peerAvatarUrl: peerAvatarUrl,
      video: video,
      outgoing: true,
      phase: CallPhase.ringingOut,
    );
    session = s;
    s.speakerOn = video;
    notifyListeners();
    final media = await _openMedia(video);
    if (media != null) {
      _reset();
      return media;
    }
    unawaited(_loadIceServers());
    final res = await _socket!.emitWithAck('call:invite', {'channelId': channelId, 'kind': video ? 'video' : 'audio'});
    if (session != s) return null; // hung up meanwhile
    if (res['ok'] != true) {
      _reset();
      return switch (res['code']) {
        'busy' => '$peerName is on another call',
        'busy_self' => 'You are already in a call',
        'offline' || 'timeout' => 'No connection. Check your internet and try again.',
        _ => res['message']?.toString() ?? 'Could not start the call',
      };
    }
    s.callId = res['callId']?.toString() ?? '';
    await _setCallWindow(true);
    _showPage();
    notifyListeners();
    return null;
  }

  void _onAccepted(Map<String, dynamic> data) {
    final s = session;
    if (s == null || !s.outgoing || data['callId'] != s.callId) return;
    s.phase = CallPhase.connecting;
    notifyListeners();
    // Wait for the callee's offer; the connection is prepared now.
    unawaited(_createPeer().then((_) => _drainSignals()));
    _armConnectTimeout();
  }

  // ── Incoming ──────────────────────────────────────────────────────────
  void _onIncoming(Map<String, dynamic> data) {
    final callId = data['callId']?.toString() ?? '';
    if (callId.isEmpty) return;
    if (session?.callId == callId) return; // socket + push for the same call
    if (inCall) return; // the server marks us busy
    final from = data['from'];
    final s = CallSession(
      callId: callId,
      channelId: data['channelId']?.toString() ?? '',
      peerId: (from is Map ? from['id'] : data['callerId'])?.toString() ?? '',
      peerName: (from is Map ? from['name'] : data['callerName'])?.toString() ?? 'Doctor',
      peerAvatarUrl: (from is Map ? from['avatarUrl'] : data['callerAvatarUrl'])?.toString(),
      video: data['kind']?.toString() == 'video',
      outgoing: false,
      phase: CallPhase.ringingIn,
    );
    s.speakerOn = s.video;
    session = s;
    notifyListeners();
    final ringMs = int.tryParse(data['ringMs']?.toString() ?? '') ?? 45000;
    _ringingUntil = DateTime.now().add(Duration(milliseconds: ringMs));
    if (WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed) {
      // Vocle is on screen: ring with the phone's ringtone. A notification
      // banner would sit on top of the call screen (device check 12-14).
      unawaited(CallNotification.cancel(callId));
      unawaited(_ring(true));
    } else {
      // Ringtone + heads-up over other apps / the lock screen.
      unawaited(CallNotification.showIncoming({
        ...data,
        'callerName': s.peerName,
        'expiresAt': data['expiresAt'] ?? DateTime.now().millisecondsSinceEpoch + ringMs,
      }));
    }
    unawaited(_setCallWindow(true));
    unawaited(_loadIceServers());
    _showPage();
  }

  Future<void> _openFromNotification(Map<String, dynamic> data, {required bool accept}) async {
    final callId = data['callId']?.toString() ?? '';
    if (callId.isEmpty || _api == null) return;
    if (session?.callId != callId) {
      try {
        final res = await _api!.get<Map<String, dynamic>>('/api/calls/$callId', parser: (j) => Map<String, dynamic>.from(j['call'] as Map));
        final call = res.data;
        if (call == null || call['live'] != true || call['status'] != 'ringing' || call['calleeId'] != _myId?.call()) {
          await CallNotification.cancel(callId);
          return;
        }
        _onIncoming({...call, 'ringMs': 30000});
      } catch (_) {
        return;
      }
    }
    if (accept) await answer();
  }

  /// Answer the ringing call.
  Future<void> answer() async {
    final s = session;
    if (s == null || s.phase != CallPhase.ringingIn) return;
    unawaited(_ring(false));
    await CallNotification.cancel(s.callId);
    s.phase = CallPhase.connecting;
    notifyListeners();
    final media = await _openMedia(s.video);
    if (media != null) {
      await decline();
      _snack(media);
      return;
    }
    final res = await _socket!.emitWithAck('call:accept', {'callId': s.callId});
    if (session != s) return;
    if (res['ok'] != true) {
      _finish(res['code'] == 'gone' ? 'Call ended' : 'Could not answer the call');
      return;
    }
    await _createPeer();
    final offer = await _pc!.createOffer({
      'offerToReceiveAudio': 1,
      'offerToReceiveVideo': s.video ? 1 : 0,
    });
    await _pc!.setLocalDescription(offer);
    _sendSignal({'description': {'type': offer.type, 'sdp': offer.sdp}});
    _armConnectTimeout();
  }

  Future<void> decline() async {
    final s = session;
    if (s == null) return;
    await CallNotification.cancel(s.callId);
    unawaited(_socket?.emitWithAck('call:decline', {'callId': s.callId}));
    _finish('Declined');
  }

  void _onAnsweredElsewhere(Map<String, dynamic> data) {
    final s = session;
    if (s != null && s.callId == data['callId'] && s.phase == CallPhase.ringingIn) {
      _finish('Answered on another device');
    }
  }

  // ── Both sides ────────────────────────────────────────────────────────
  Future<void> hangUp() async {
    final s = session;
    if (s == null) return;
    if (s.callId.isNotEmpty) {
      final event = switch (s.phase) {
        CallPhase.ringingOut => 'call:cancel',
        CallPhase.ringingIn => 'call:decline',
        _ => 'call:end',
      };
      unawaited(_socket?.emitWithAck(event, {'callId': s.callId}));
      await CallNotification.cancel(s.callId);
    }
    _finish('Call ended');
  }

  void _onEnded(Map<String, dynamic> data) {
    final s = session;
    if (s == null || data['callId'] != s.callId) return;
    final reason = data['reason']?.toString() ?? '';
    unawaited(CallNotification.cancel(s.callId));
    _finish(switch (reason) {
      'declined' => s.outgoing ? '${s.peerName} declined' : 'Declined',
      'no_answer' => s.outgoing ? 'No answer' : 'Missed call',
      'busy' => '${s.peerName} is on another call',
      'cancelled' => s.outgoing ? 'Call ended' : 'Missed call',
      'failed' => 'Call dropped',
      _ => 'Call ended',
    });
  }

  void _onSignal(Map<String, dynamic> data) {
    final s = session;
    if (s == null || data['callId'] != s.callId) return;
    final signal = data['data'];
    if (signal is! Map) return;
    final m = Map<String, dynamic>.from(signal);
    if (_pc == null) {
      _pendingSignals.add(m);
      return;
    }
    unawaited(_applySignal(m));
  }

  Future<void> _drainSignals() async {
    final queued = List.of(_pendingSignals);
    _pendingSignals.clear();
    for (final m in queued) {
      await _applySignal(m);
    }
  }

  Future<void> _applySignal(Map<String, dynamic> m) async {
    final pc = _pc;
    if (pc == null) return;
    try {
      final d = m['description'];
      if (d is Map) {
        await pc.setRemoteDescription(RTCSessionDescription(d['sdp']?.toString(), d['type']?.toString()));
        _remoteSet = true;
        for (final c in _pendingCandidates) {
          await pc.addCandidate(c);
        }
        _pendingCandidates.clear();
        if (d['type'] == 'offer') {
          final answer = await pc.createAnswer({});
          await pc.setLocalDescription(answer);
          _sendSignal({'description': {'type': answer.type, 'sdp': answer.sdp}});
        }
        return;
      }
      final c = m['candidate'];
      if (c is Map) {
        final cand = RTCIceCandidate(
          c['candidate']?.toString(),
          c['sdpMid']?.toString(),
          (c['sdpMLineIndex'] as num?)?.toInt(),
        );
        if (_remoteSet) {
          await pc.addCandidate(cand);
        } else {
          _pendingCandidates.add(cand);
        }
      }
    } catch (e) {
      debugPrint('Call signal failed: $e');
    }
  }

  void _sendSignal(Map<String, dynamic> data) {
    final s = session;
    if (s == null || s.callId.isEmpty) return;
    unawaited(_socket?.emitWithAck('call:signal', {'callId': s.callId, 'data': data}));
  }

  Future<void> _loadIceServers() async {
    if (_iceServers != null && _iceFetchedAt != null && DateTime.now().difference(_iceFetchedAt!) < const Duration(minutes: 30)) {
      return;
    }
    try {
      final res = await _api!.get<List<Map<String, dynamic>>>(
        '/api/calls/ice-servers',
        parser: (j) => [for (final s in (j['iceServers'] as List? ?? const [])) Map<String, dynamic>.from(s as Map)],
      );
      _iceServers = res.data;
      _iceFetchedAt = DateTime.now();
    } catch (_) {}
  }

  Future<void> _createPeer() async {
    if (_pc != null) return;
    await _loadIceServers();
    final pc = await createPeerConnection({
      'iceServers': _iceServers ?? [
        {'urls': ['stun:stun.l.google.com:19302']},
      ],
      'sdpSemantics': 'unified-plan',
    });
    _pc = pc;
    final local = _local;
    if (local != null) {
      for (final t in local.getTracks()) {
        await pc.addTrack(t, local);
      }
    }
    pc.onIceCandidate = (c) {
      if (c.candidate == null) return;
      _sendSignal({
        'candidate': {'candidate': c.candidate, 'sdpMid': c.sdpMid, 'sdpMLineIndex': c.sdpMLineIndex},
      });
    };
    pc.onTrack = (e) {
      if (e.streams.isEmpty) return;
      remoteRenderer?.srcObject = e.streams.first;
      if (e.track.kind == 'video') session?.remoteVideo = true;
      notifyListeners();
    };
    pc.onIceConnectionState = (state) {
      final s = session;
      if (s == null) return;
      switch (state) {
        case RTCIceConnectionState.RTCIceConnectionStateConnected:
        case RTCIceConnectionState.RTCIceConnectionStateCompleted:
          _disconnectTimer?.cancel();
          _connectTimer?.cancel();
          if (s.phase != CallPhase.connected) {
            s.phase = CallPhase.connected;
            s.connectedAt ??= DateTime.now();
            unawaited(Helper.setSpeakerphoneOn(s.speakerOn));
            _ticker ??= Timer.periodic(const Duration(seconds: 1), (_) => notifyListeners());
          }
          notifyListeners();
        case RTCIceConnectionState.RTCIceConnectionStateDisconnected:
          // Brief network change: give it time to recover.
          _disconnectTimer?.cancel();
          _disconnectTimer = Timer(const Duration(seconds: 12), () => _fail('Call dropped — connection lost'));
        case RTCIceConnectionState.RTCIceConnectionStateFailed:
          _fail('Call dropped — connection lost');
        default:
          break;
      }
    };
  }

  void _armConnectTimeout() {
    _connectTimer?.cancel();
    _connectTimer = Timer(const Duration(seconds: 30), () {
      if (session?.phase == CallPhase.connecting) {
        _fail('Could not connect the call. Check your connection and try again.');
      }
    });
  }

  void _fail(String message) {
    final s = session;
    if (s == null || s.phase == CallPhase.ended) return;
    unawaited(_socket?.emitWithAck('call:end', {'callId': s.callId, 'reason': 'failed'}));
    _finish(message);
  }

  /// null = ok, else a message (microphone / camera refused).
  Future<String?> _openMedia(bool video) async {
    try {
      final stream = await navigator.mediaDevices.getUserMedia({
        'audio': {'echoCancellation': true, 'noiseSuppression': true, 'autoGainControl': true},
        'video': video ? {'facingMode': 'user', 'width': 640, 'height': 480, 'frameRate': 24} : false,
      });
      _local = stream;
      localRenderer = RTCVideoRenderer();
      remoteRenderer = RTCVideoRenderer();
      await localRenderer!.initialize();
      await remoteRenderer!.initialize();
      if (video) localRenderer!.srcObject = stream;
      return null;
    } catch (e) {
      debugPrint('Call media failed: $e');
      return video
          ? 'Vocle needs the camera and microphone for video calls. Allow them in Settings → Apps → Vocle → Permissions.'
          : 'Vocle needs the microphone for calls. Allow it in Settings → Apps → Vocle → Permissions.';
    }
  }

  // ── Controls ──────────────────────────────────────────────────────────
  void toggleMute() {
    final s = session;
    if (s == null) return;
    s.muted = !s.muted;
    for (final t in _local?.getAudioTracks() ?? const <MediaStreamTrack>[]) {
      t.enabled = !s.muted;
    }
    notifyListeners();
  }

  void toggleSpeaker() {
    final s = session;
    if (s == null) return;
    s.speakerOn = !s.speakerOn;
    unawaited(Helper.setSpeakerphoneOn(s.speakerOn));
    notifyListeners();
  }

  void toggleCamera() {
    final s = session;
    if (s == null || !s.video) return;
    s.cameraOff = !s.cameraOff;
    for (final t in _local?.getVideoTracks() ?? const <MediaStreamTrack>[]) {
      t.enabled = !s.cameraOff;
    }
    notifyListeners();
  }

  Future<void> switchCamera() async {
    final s = session;
    final tracks = _local?.getVideoTracks() ?? const <MediaStreamTrack>[];
    if (s == null || tracks.isEmpty) return;
    await Helper.switchCamera(tracks.first);
    s.frontCamera = !s.frontCamera;
    notifyListeners();
  }

  // ── Plumbing ──────────────────────────────────────────────────────────
  void _showPage() {
    if (_pageOpen) return;
    final nav = _navigator?.currentState;
    if (nav == null) return;
    _pageOpen = true;
    unawaited(nav
        .push(MaterialPageRoute<void>(
          fullscreenDialog: true,
          settings: const RouteSettings(name: '/call'),
          builder: (_) => pageBuilder!(),
        ))
        .whenComplete(() => _pageOpen = false));
  }

  /// Set by the app (keeps this file free of the page import cycle).
  static Widget Function()? pageBuilder;

  void _snack(String message) {
    final ctx = _navigator?.currentContext;
    if (ctx == null) return;
    ScaffoldMessenger.maybeOf(ctx)?.showSnackBar(SnackBar(content: Text(message)));
  }

  void _finish(String message) {
    final s = session;
    if (s == null || s.phase == CallPhase.ended) return;
    s.phase = CallPhase.ended;
    s.endMessage = message;
    notifyListeners();
    unawaited(_ring(false));
    _teardownMedia();
    unawaited(_setCallWindow(false));
    // Leave "Call ended" on screen briefly, then close the page.
    Timer(const Duration(milliseconds: 1400), () {
      if (session == s) {
        session = null;
        notifyListeners();
      }
    });
  }

  void _teardownMedia() {
    _connectTimer?.cancel();
    _disconnectTimer?.cancel();
    _ticker?.cancel();
    _ticker = null;
    _pendingSignals.clear();
    _pendingCandidates.clear();
    _remoteSet = false;
    final local = _local;
    _local = null;
    for (final t in local?.getTracks() ?? const <MediaStreamTrack>[]) {
      unawaited(t.stop());
    }
    unawaited(local?.dispose());
    final pc = _pc;
    _pc = null;
    unawaited(pc?.close());
    final lr = localRenderer;
    final rr = remoteRenderer;
    localRenderer = null;
    remoteRenderer = null;
    lr?.srcObject = null;
    rr?.srcObject = null;
    unawaited(lr?.dispose());
    unawaited(rr?.dispose());
  }

  void _reset() {
    _teardownMedia();
    session = null;
    notifyListeners();
  }

  Future<void> _ring(bool on) async {
    try {
      await _window.invokeMethod<void>('ring', {'on': on});
    } catch (_) {}
  }

  Future<void> _setCallWindow(bool on) async {
    try {
      await _window.invokeMethod<void>('setCallMode', {'on': on});
    } catch (_) {}
  }

  /// Is the phone locked (call answered from the lock screen)?
  Future<bool> phoneLocked() async {
    try {
      return await _window.invokeMethod<bool>('isLocked') ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Signed out / account changed: end anything in progress.
  void reset() {
    if (inCall) unawaited(hangUp());
  }

  @visibleForTesting
  void debugSetSession(CallSession? s) {
    session = s;
    notifyListeners();
  }
}
