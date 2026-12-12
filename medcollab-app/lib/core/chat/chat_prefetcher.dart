import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:medcollab_app/core/chat/chat_transcript_cache.dart';
import 'package:medcollab_app/features/messages/data/repositories/message_repository.dart';
import 'package:medcollab_app/features/spaces/data/models/channel_model.dart';

/// Warms [ChatTranscriptCache] for the chats a doctor is most likely to
/// open next (beta 11-14, issue 2), so tapping one paints its messages
/// instantly instead of waiting a round trip to the server. The chat still
/// refreshes silently on open.
///
/// Background work must never slow the screen the doctor is looking at
/// (beta 12-12, performance): the groups list and the DM list both ask for
/// warming, and each used to start its own workers — four background
/// requests racing the visible screen's own loads on mobile data. Now:
/// - one shared queue for every caller, at most [maxWorkers] requests at a
///   time in total;
/// - nothing starts until [startDelay] after the first request to warm, so
///   the visible lists load first;
/// - only the [max] most recent chats, a chat already queued or in flight is
///   not queued again, and a chat whose cached newest message is already the
///   latest one is skipped.
/// In memory only (cleared at sign-out) — no message content is written to
/// disk.
class ChatPrefetcher {
  ChatPrefetcher(this._repository, {this.startDelay = const Duration(milliseconds: 1200)});

  final MessageRepository _repository;
  final Duration startDelay;
  final Set<String> _inFlight = {};
  final List<ChannelModel> _queue = [];
  int _workers = 0;
  DateTime? _firstAsk;

  /// Chats warmed in this session (for tests / logs).
  @visibleForTesting
  final List<String> warmed = [];

  static const defaultMax = 6;
  static const maxWorkers = 2;

  Future<void> warm(
    Iterable<ChannelModel> chats, {
    int max = defaultMax,
    int concurrency = maxWorkers,
  }) async {
    final ranked = chats
        .where((c) => c.id.isNotEmpty && c.lastMessage?.messageId != null)
        .toList()
      ..sort((a, b) {
        final at = a.lastMessage?.sentAt ?? DateTime(0);
        final bt = b.lastMessage?.sentAt ?? DateTime(0);
        return bt.compareTo(at);
      });

    var added = 0;
    for (final c in ranked) {
      if (added >= max) break;
      if (_inFlight.contains(c.id) || _queue.any((q) => q.id == c.id) || _isFresh(c)) continue;
      _queue.add(c);
      added++;
    }
    if (_queue.isEmpty) return;

    // Let the visible screen's own requests go first.
    _firstAsk ??= DateTime.now();
    final wait = startDelay - DateTime.now().difference(_firstAsk!);
    if (wait > Duration.zero) await Future<void>.delayed(wait);

    final limit = math.min(concurrency.clamp(1, maxWorkers), maxWorkers);
    final started = <Future<void>>[];
    while (_workers < limit && _queue.isNotEmpty) {
      _workers++;
      started.add(_worker());
    }
    await Future.wait(started);
  }

  Future<void> _worker() async {
    try {
      while (_queue.isNotEmpty) {
        final c = _queue.removeAt(0);
        if (_inFlight.contains(c.id)) continue;
        _inFlight.add(c.id);
        try {
          // Never overwrite a transcript an open chat saved meanwhile.
          if (_isFresh(c)) continue;
          final page = await _repository.getMessages(c.id);
          if (ChatTranscriptCache.messagesFor(c.id) == null || !_isFresh(c)) {
            ChatTranscriptCache.save(c.id, page.messages, hasMore: page.hasMore);
            warmed.add(c.id);
          }
        } catch (_) {
          // Prefetch is best effort; the chat loads normally when opened.
        } finally {
          _inFlight.remove(c.id);
        }
      }
    } finally {
      _workers--;
    }
  }

  /// Cached transcript already ends with the chat's latest message.
  static bool _isFresh(ChannelModel c) {
    final cached = ChatTranscriptCache.messagesFor(c.id);
    if (cached == null || cached.isEmpty) return false;
    final latest = c.lastMessage?.messageId;
    return latest != null && cached.any((m) => m.id == latest);
  }
}
