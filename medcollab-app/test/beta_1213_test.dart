// Beta round 12-13 (app): notification history pruning, voice "Played",
// multi-emoji picker, request note, pinned chats, Needl photo source,
// transcript languages.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medcollab_app/core/chat/pinned_chats.dart';
import 'package:medcollab_app/core/constants/app_enums.dart';
import 'package:medcollab_app/core/notifications/grouped_message_notification.dart';
import 'package:medcollab_app/core/speech/speech_languages.dart';
import 'package:medcollab_app/features/auth/data/models/user_model.dart';
import 'package:medcollab_app/features/messages/data/models/message_model.dart';
import 'package:medcollab_app/features/messages/data/models/message_read_receipt.dart';
import 'package:medcollab_app/features/messages/presentation/widgets/emoji_picker.dart';
import 'package:medcollab_app/features/messages/presentation/widgets/message_request_prompt.dart';
import 'package:medcollab_app/features/messages/presentation/widgets/voice_note.dart';
import 'package:medcollab_app/features/spaces/data/models/channel_model.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('item 1: shade history of read chats is forgotten', () {
    test('pruneRead keeps only chats the server says are unread', () async {
      SharedPreferences.setMockInitialValues({
        'vocle_notif_lines_chatA': '[{"text":"old","at":1}]',
        'vocle_notif_lines_chatB': '[{"text":"old","at":1}]',
        'vocle_notif_lines_solo-123': '[{"text":"x","at":1}]',
        'unrelated_key': 'keep',
      });
      await GroupedMessageNotification.pruneRead({'chatB'});
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getString('vocle_notif_lines_chatA'), isNull, reason: 'read chat forgotten');
      expect(prefs.getString('vocle_notif_lines_chatB'), isNotNull, reason: 'still unread');
      expect(prefs.getString('vocle_notif_lines_solo-123'), isNull);
      expect(prefs.getString('unrelated_key'), 'keep');
    });

    test('mark all read forgets every chat', () async {
      SharedPreferences.setMockInitialValues({'vocle_notif_lines_chatA': '[]'});
      await GroupedMessageNotification.pruneRead(const {});
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getKeys().where((k) => k.startsWith('vocle_notif_lines_')), isEmpty);
    });
  });

  group('item 2: voice message "Played"', () {
    test('playedBy is parsed with the time of the first play', () {
      final m = MessageModel.fromJson({
        '_id': 'v1',
        'channelId': 'c',
        'type': 'audio',
        'senderId': {'_id': 'me', 'name': 'Meera'},
        'content': {'mediaUrl': 'https://res.cloudinary.com/x/v.m4a'},
        'playedBy': [
          {'userId': 'bala', 'playedAt': '2026-12-13T10:00:00Z'},
        ],
      });
      expect(m.playedBy.single.userId, 'bala');
      expect(m.playedBy.single.readAt, DateTime.utc(2026, 12, 13, 10));
    });

    testWidgets('sender sees the blue "Played" mic; receiver\'s play is reported', (tester) async {
      var plays = 0;
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: Column(children: [
            VoiceNoteBubble(
              messageId: 'mine',
              url: null,
              isMine: true,
              playedBy: const [MessageReadReceipt(userId: 'bala')],
            ),
            VoiceNoteBubble(
              messageId: 'theirs',
              url: 'https://res.cloudinary.com/x/v.m4a',
              isMine: false,
              onPlay: () => plays++,
            ),
          ]),
        ),
      ));
      expect(find.byKey(const Key('voice-played-mine')), findsOneWidget);
      expect(find.text(' Played'), findsOneWidget);
      // Not played yet on the receiver's own copy: no "Played" label there.
      expect(find.byKey(const Key('voice-played-theirs')), findsNothing);
      VoiceNotePlayback.instance.resetForTest();
      VoiceNotePlayback.instance = VoiceNotePlayback(engineFactory: _SilentEngine.new);
      await tester.tap(find.bySemanticsLabel('Play voice message').last);
      await tester.pump();
      expect(plays, 1);
    });
  });

  group('item 10: several emojis in one go', () {
    testWidgets('the picker stays open, each tap applies, Done closes', (tester) async {
      SharedPreferences.setMockInitialValues({});
      final picked = <String>[];
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => showEmojiPickerSheet(context, onPick: picked.add, selected: {'👍'}),
              child: const Text('open'),
            ),
          ),
        ),
      ));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('emoji-🙏')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('emoji-✅')));
      await tester.pump();
      expect(picked, ['🙏', '✅']);
      expect(find.text('2 picked'), findsOneWidget, reason: 'sheet still open');
      await tester.tap(find.byKey(const Key('emoji-done')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('emoji-done')), findsNothing);
    });
  });

  group('item 16: message requests always carry a note', () {
    test('pre-filled "Hi …" note names both doctors', () {
      const me = UserModel(id: 'me', name: 'Meera Iyer', displayTitle: 'Dr', role: UserRole.pgResident, institution: 'KEM Mumbai');
      final note = defaultRequestNote(me: me, peerName: 'Dr Bala Krishnan');
      expect(note, startsWith('Hi Dr Bala Krishnan, I\'m Dr Meera Iyer ('));
      expect(note, contains('KEM Mumbai'));
      expect(note, endsWith("I'd like to connect on Vocle."));
      expect(defaultRequestNote(), "Hi. I'd like to connect on Vocle.");
    });
  });

  group('item 15: pinned chats first', () {
    test('pinned items go to the top in pin order; the rest keep theirs', () {
      PinnedChats.instance.seedForTest(['c', 'a']);
      final sorted = PinnedChats.instance.sortPinnedFirst(['a', 'b', 'c', 'd'], (x) => x);
      expect(sorted, ['c', 'a', 'b', 'd']);
      PinnedChats.instance.reset();
      expect(PinnedChats.instance.sortPinnedFirst(['a', 'b'], (x) => x), ['a', 'b']);
    });
  });

  group('items 12/14: a Needl shows its own photo, never a member\'s', () {
    test('photoUrl: Needl → its own photo or none; 1:1 DM → the peer\'s', () {
      const peer = UserModel(id: 'p', name: 'Bala', avatarUrl: 'https://x/bala.jpg');
      const needl = ChannelModel(
        id: 'n', name: '', type: ChannelType.direct, isNeedl: true, peer: peer,
        members: [UserModel(id: 'a'), UserModel(id: 'b'), peer],
      );
      expect(needl.photoUrl, isNull, reason: 'default group icon until a photo is set');
      expect(needl.copyWith(avatarUrl: 'https://x/group.jpg').photoUrl, 'https://x/group.jpg');
      const dm = ChannelModel(id: 'd', name: '', type: ChannelType.direct, peer: peer, members: [UserModel(id: 'a'), peer]);
      expect(dm.photoUrl, 'https://x/bala.jpg');
    });
  });

  group('items 6/11: transcript languages', () {
    test('several languages, main first; never empty', () async {
      SharedPreferences.setMockInitialValues({});
      final langs = SpeechLanguages.instance..resetForTest();
      await langs.set(['ta-IN', 'en-IN', 'xx-XX']);
      expect(langs.tags, ['ta-IN', 'en-IN'], reason: 'unknown tags dropped');
      expect(langs.primary, 'ta-IN');
      await langs.set(const []);
      expect(langs.tags, ['en-IN']);
    });
  });
}

class _SilentEngine implements VoicePlayerEngine {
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
  Future<void> seek(Duration d) async {}
  @override
  Future<void> setSpeed(double s) async {}
}
