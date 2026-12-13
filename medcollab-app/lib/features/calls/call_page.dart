import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:medcollab_app/features/calls/call_controller.dart';
import 'package:medcollab_app/shared/presentation/widgets/app_avatar.dart';

/// Full-screen call (ringing, connecting, in call). Back does nothing while
/// a call is live: the only ways out are Hang up / Decline — so a call
/// answered on a locked phone never leads into the rest of Vocle.
class CallPage extends StatelessWidget {
  const CallPage({super.key});

  static const _bg = Color(0xFF0B1726);

  @override
  Widget build(BuildContext context) {
    final c = CallController.instance;
    return ListenableBuilder(
      listenable: c,
      builder: (context, _) {
        final s = c.session;
        if (s == null) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (context.mounted) Navigator.of(context).maybePop();
          });
          return const Scaffold(backgroundColor: _bg);
        }
        return PopScope(
          canPop: s.phase == CallPhase.ended,
          child: AnnotatedRegion<SystemUiOverlayStyle>(
            value: SystemUiOverlayStyle.light,
            child: Scaffold(
              backgroundColor: _bg,
              body: Stack(
                children: [
                  if (s.video && s.remoteVideo && c.remoteRenderer != null && s.phase == CallPhase.connected)
                    Positioned.fill(
                      child: RTCVideoView(
                        c.remoteRenderer!,
                        key: const Key('call-remote-video'),
                        objectFit: RTCVideoViewObjectFit.RTCVideoViewObjectFitCover,
                      ),
                    ),
                  SafeArea(
                    child: Column(
                      children: [
                        const SizedBox(height: 32),
                        if (!(s.video && s.remoteVideo && s.phase == CallPhase.connected)) ...[
                          AppAvatar(name: s.peerName, imageUrl: s.peerAvatarUrl, size: 104),
                          const SizedBox(height: 20),
                        ],
                        Text(
                          s.peerName,
                          key: const Key('call-peer-name'),
                          textAlign: TextAlign.center,
                          style: const TextStyle(color: Colors.white, fontSize: 26, fontWeight: FontWeight.w600),
                        ),
                        const SizedBox(height: 8),
                        Text(
                          _status(c, s),
                          key: const Key('call-status'),
                          style: const TextStyle(color: Color(0xFFB8C7D9), fontSize: 16),
                        ),
                        const Spacer(),
                        if (s.phase == CallPhase.ringingIn)
                          _IncomingButtons(video: s.video)
                        else if (s.phase != CallPhase.ended)
                          _InCallButtons(session: s),
                        const SizedBox(height: 36),
                      ],
                    ),
                  ),
                  if (s.video && c.localRenderer != null && !s.cameraOff && s.phase != CallPhase.ended)
                    Positioned(
                      right: 16,
                      top: MediaQuery.paddingOf(context).top + 16,
                      width: 108,
                      height: 150,
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(14),
                        child: RTCVideoView(
                          c.localRenderer!,
                          key: const Key('call-local-video'),
                          mirror: s.frontCamera,
                          objectFit: RTCVideoViewObjectFit.RTCVideoViewObjectFitCover,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  static String _status(CallController c, CallSession s) {
    final kind = s.video ? 'video call' : 'voice call';
    return switch (s.phase) {
      CallPhase.ringingOut => s.callId.isEmpty ? 'Calling…' : 'Ringing…',
      CallPhase.ringingIn => 'Incoming $kind',
      CallPhase.connecting => 'Connecting…',
      CallPhase.connected => _clock(c.elapsed),
      CallPhase.ended => s.endMessage ?? 'Call ended',
    };
  }

  static String _clock(Duration d) {
    final h = d.inHours;
    final m = d.inMinutes.remainder(60).toString().padLeft(h > 0 ? 2 : 1, '0');
    final sec = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    return h > 0 ? '$h:$m:$sec' : '$m:$sec';
  }
}

class _IncomingButtons extends StatelessWidget {
  const _IncomingButtons({required this.video});
  final bool video;

  @override
  Widget build(BuildContext context) {
    final c = CallController.instance;
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceEvenly,
      children: [
        _RoundButton(
          key: const Key('call-decline'),
          icon: Icons.call_end,
          label: 'Decline',
          color: const Color(0xFFE5484D),
          onTap: c.decline,
        ),
        _RoundButton(
          key: const Key('call-answer'),
          icon: video ? Icons.videocam : Icons.call,
          label: 'Answer',
          color: const Color(0xFF12A150),
          onTap: c.answer,
        ),
      ],
    );
  }
}

class _InCallButtons extends StatelessWidget {
  const _InCallButtons({required this.session});
  final CallSession session;

  @override
  Widget build(BuildContext context) {
    final c = CallController.instance;
    final s = session;
    return Column(
      children: [
        Wrap(
          alignment: WrapAlignment.center,
          spacing: 18,
          runSpacing: 14,
          children: [
            _RoundButton(
              key: const Key('call-mute'),
              icon: s.muted ? Icons.mic_off : Icons.mic,
              label: s.muted ? 'Unmute' : 'Mute',
              selected: s.muted,
              onTap: c.toggleMute,
            ),
            _RoundButton(
              key: const Key('call-speaker'),
              icon: s.speakerOn ? Icons.volume_up : Icons.hearing,
              label: s.speakerOn ? 'Speaker' : 'Phone',
              selected: s.speakerOn,
              onTap: c.toggleSpeaker,
            ),
            if (s.video) ...[
              _RoundButton(
                key: const Key('call-camera'),
                icon: s.cameraOff ? Icons.videocam_off : Icons.videocam,
                label: s.cameraOff ? 'Camera off' : 'Camera',
                selected: s.cameraOff,
                onTap: c.toggleCamera,
              ),
              _RoundButton(
                key: const Key('call-flip'),
                icon: Icons.cameraswitch_outlined,
                label: 'Flip',
                onTap: c.switchCamera,
              ),
            ],
          ],
        ),
        const SizedBox(height: 28),
        _RoundButton(
          key: const Key('call-hangup'),
          icon: Icons.call_end,
          label: 'End',
          color: const Color(0xFFE5484D),
          onTap: c.hangUp,
        ),
      ],
    );
  }
}

class _RoundButton extends StatelessWidget {
  const _RoundButton({
    required this.icon,
    required this.label,
    required this.onTap,
    this.color,
    this.selected = false,
    super.key,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final Color? color;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    final bg = color ?? (selected ? Colors.white : const Color(0x33FFFFFF));
    final fg = color != null ? Colors.white : (selected ? const Color(0xFF0B1726) : Colors.white);
    return Semantics(
      button: true,
      label: label,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Material(
            color: bg,
            shape: const CircleBorder(),
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: onTap,
              child: SizedBox(width: 64, height: 64, child: Icon(icon, color: fg, size: 28)),
            ),
          ),
          const SizedBox(height: 6),
          Text(label, style: const TextStyle(color: Color(0xFFDCE6F2), fontSize: 13)),
        ],
      ),
    );
  }
}
