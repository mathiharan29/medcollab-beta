import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medcollab_app/core/chat/chat_prefetcher.dart';
import 'package:medcollab_app/core/chat/chat_transcript_cache.dart';
import 'package:medcollab_app/core/chat/pinned_chats.dart';
import 'package:medcollab_app/core/theme/app_colors.dart';
import 'package:medcollab_app/core/theme/theme_brightness_sync.dart';
import 'package:medcollab_app/core/theme/theme_mode_cubit.dart';
import 'package:medcollab_app/features/auth/data/models/user_model.dart';
import 'package:medcollab_app/features/messages/data/models/message_model.dart';
import 'package:medcollab_app/features/messages/data/repositories/message_repository.dart';
import 'package:medcollab_app/features/messages/presentation/widgets/chat_wallpaper.dart';
import 'package:medcollab_app/features/spaces/data/models/channel_model.dart';
import 'package:medcollab_app/features/spaces/data/models/last_message_preview.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fakes/chat_fakes.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('FR-PRO-06 palette tokens and per-chat wallpaper survive legacy settings', () async {
    addTearDown(() {
      AppColors.setBrightness(Brightness.light);
      AppColors.setAccent();
    });
    for (final brightness in Brightness.values) {
      AppColors.setBrightness(brightness);
      final dark = brightness == Brightness.dark;
      for (final palette in ThemePalette.values) {
        ThemeBrightnessSync.applyPalette(palette);
        final primary = palette == ThemePalette.teal ? AppColorsLight.tealPrimary : palette.primary;
        final deep = palette == ThemePalette.teal ? AppColorsLight.tealDark : palette.primaryDark;
        expect(AppColors.primary, primary);
        expect(AppColors.tealPrimary, primary);
        expect(AppColors.tealDark, deep);
        final tint = palette == ThemePalette.teal
            ? (dark ? AppColorsDark.tealTint : AppColorsLight.tealTint)
            : Color.alphaBlend(
                palette.primary.withValues(alpha: dark ? 0.22 : 0.10),
                dark ? AppColorsDark.surfaceCard : Colors.white,
              );
        expect(AppColors.tealTint, tint);
      }
      ThemeBrightnessSync.applyPalette(ThemePalette.teal);
      expect(AppColors.primary, AppColorsLight.tealPrimary);
      for (final wallpaper in ChatWallpaper.values) {
        expect(wallpaper.color, dark ? wallpaper.dark : wallpaper.light);
        expect(wallpaper.mineBubble, dark ? wallpaper.bubbleDark : wallpaper.bubbleLight);
      }
    }

    SharedPreferences.setMockInitialValues({'chat_wallpaper_v1': 'old-mint'});
    final wallpaper = ChatWallpaperStore.instance;
    await wallpaper.load();
    expect(wallpaper.resolve('chat-a'), ChatWallpaper.clinical);
    await wallpaper.set(ChatWallpaper.plain);
    await wallpaper.setForChat('chat-a', ChatWallpaper.scrubs);
    expect(wallpaper.resolve('chat-a'), ChatWallpaper.scrubs);
    expect(wallpaper.resolve('chat-b'), ChatWallpaper.plain);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString('chat_wallpaper_v1'), 'plain');
    expect(jsonDecode(prefs.getString('chat_theme_per_chat_v1')!), {'chat-a': 'scrubs'});
  });

  testWidgets('FR-OFF-07 the shared prefetch queue delays and bounds concurrent reads', (tester) async {
    ChatTranscriptCache.clearAll();
    addTearDown(ChatTranscriptCache.clearAll);
    final repo = _PendingTranscripts();
    final prefetcher = ChatPrefetcher(repo);
    const ids = ['dm', 'needl', 'channel', 'group', 'second-dm'];
    ChannelModel chat(String id) =>
        ChannelModel(id: id, name: id, lastMessage: LastMessagePreview(messageId: 'latest-$id'));
    expect(prefetcher.startDelay, const Duration(milliseconds: 1200));
    final scheduled = <Duration>[];
    final schedulingBeganAt = DateTime.now();
    // The queue subtracts elapsed wall-clock time before starting a timer.
    // Observe its timer deadline in the widget test's fake clock.
    final (first, second) = runZoned(
      () => (prefetcher.warm(ids.take(3).map(chat)),
        prefetcher.warm([chat('needl'), ...ids.skip(3).map(chat)])),
      zoneSpecification: ZoneSpecification(createTimer: (self, parent, zone, duration, callback) {
        scheduled.add(duration);
        return parent.createTimer(zone, duration, callback);
      }),
    );
    final elapsedWhileScheduling = DateTime.now().difference(schedulingBeganAt);
    expect(scheduled, hasLength(2));
    for (final delay in scheduled) {
      expect(delay, greaterThan(Duration.zero));
      expect(delay, greaterThanOrEqualTo(prefetcher.startDelay - elapsedWhileScheduling));
      expect(delay, lessThanOrEqualTo(prefetcher.startDelay));
    }
    const tick = Duration(microseconds: 1);
    final deadline = scheduled.reduce((a, b) => a < b ? a : b);
    await tester.pump(deadline - tick);
    expect(repo.calls, isEmpty);
    await tester.pump(tick);
    expect(repo.calls, hasLength(2));
    final firstPair = List<String>.of(repo.calls);
    final duplicate = prefetcher.warm(firstPair.map(chat));
    for (var count = 0; count < ids.length; count++) {
      expect(repo.pending.length, inInclusiveRange(1, 2));
      repo.finish(repo.pending.keys.first);
      await tester.pump();
    }
    await tester.pump(const Duration(milliseconds: 1200));
    await Future.wait([first, second, duplicate]);
    expect(repo.calls, unorderedEquals(ids));
    expect(repo.maxInFlight, 2);
    for (final id in ids) {
      final stored = ChatTranscriptCache.messagesFor(id)!.single;
      expect(stored.id, 'latest-$id');
      expect(stored.channelId, id);
    }
    await prefetcher.warm(ids.map(chat));
    expect(repo.calls, hasLength(ids.length));
  });

  testWidgets('FR-HOME-05 optimistic pins recover and use the server order', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    final transport = _PinTransport();
    final api = isolatedApiClient()..dio.httpClientAdapter = transport;
    final pins = PinnedChats.instance..reset();
    pins.attach(api);
    pins.seedForTest(['space']);
    addTearDown(pins.reset);
    const names = ['direct', 'needl', 'space', 'other'];
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: ListenableBuilder(
          listenable: pins,
          builder: (context, _) => Column(
            children: [
              for (final id in pins.sortPinnedFirst(names, (id) => id))
                ListTile(
                  key: ValueKey(id),
                  title: Text(id),
                  onLongPress: () => showPinChatSheet(context, id: id, name: id),
                ),
            ],
          ),
        ),
      ),
    ));
    final row = find.byKey(const ValueKey('needl'));
    final toggle = find.byKey(const Key('pin-toggle'));
    Future<void> choose(String label) async {
      await tester.longPress(row);
      await tester.pumpAndSettle();
      expect(find.descendant(of: toggle, matching: find.text(label)), findsOneWidget);
      await tester.tap(toggle);
      await tester.pumpAndSettle();
    }

    await choose('Pin to top');
    expect(pins.ids, ['needl', 'space']);
    expect(tester.getTopLeft(row).dy, lessThan(tester.getTopLeft(find.byKey(const ValueKey('space'))).dy));
    transport.finish(status: 500);
    await tester.pumpAndSettle();
    expect(pins.ids, ['space']);
    expect(find.text('Could not update pins'), findsOneWidget);

    await choose('Pin to top');
    transport.finish(order: ['space', 'needl']);
    await tester.pumpAndSettle();
    expect(pins.sortPinnedFirst(names, (id) => id), ['space', 'needl', 'direct', 'other']);
    await choose('Unpin');
    expect(pins.rankOf('needl'), isNull);
    transport.finish(order: ['space']);
    await tester.pumpAndSettle();
    expect(pins.ids, ['space']);
    expect(transport.mutations, [
      {'targetId': 'needl', 'pinned': true}, {'targetId': 'needl', 'pinned': true}, {'targetId': 'needl', 'pinned': false},
    ]);
  });
}

class _PendingTranscripts extends FakeMessageRepository {
  final calls = <String>[];
  final pending = <String, Completer<MessagesPage>>{};
  int maxInFlight = 0;

  @override
  Future<MessagesPage> getMessages(String channelId, {String? before, int limit = 30}) {
    calls.add(channelId);
    final operation = pending[channelId] = Completer<MessagesPage>();
    if (pending.length > maxInFlight) maxInFlight = pending.length;
    return operation.future;
  }

  void finish(String id) {
    pending.remove(id)!.complete(MessagesPage(
      messages: [MessageModel(id: 'latest-$id', channelId: id, sender: const UserModel(id: 'a'),
          content: const MessageContent(text: 'Synthetic transcript'))],
      hasMore: false,
    ));
  }
}

class _PinTransport implements HttpClientAdapter {
  final mutations = <Object?>[];
  Completer<ResponseBody>? _pending;

  @override
  Future<ResponseBody> fetch(RequestOptions options,
      Stream<Uint8List>? requestStream, Future<void>? cancelFuture) {
    expect(options.path, '/api/users/me/pins');
    expect(options.method, 'PUT');
    mutations.add(options.data);
    _pending = Completer<ResponseBody>();
    return _pending!.future;
  }

  void finish({int status = 200, List<String> order = const []}) {
    _pending!.complete(ResponseBody.fromString(
      jsonEncode({
        'success': status == 200,
        'message': 'Synthetic pin response',
        'data': {'pinnedChats': order},
      }),
      status,
      headers: {'content-type': ['application/json']},
    ));
  }

  @override
  void close({bool force = false}) {}
}
