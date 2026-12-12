import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:medcollab_app/core/network/api_client.dart';

/// Chats pinned to the top of the lists (beta 12-13, item 15): DMs, Needls,
/// channels and communities. Stored on the server per doctor
/// (`pinnedChats` on the profile, `PUT /api/users/me/pins`), so pins follow
/// the account across phones. Newest pin first; at most 10.
class PinnedChats extends ChangeNotifier {
  PinnedChats._();

  static final PinnedChats instance = PinnedChats._();

  static const maxPins = 10;

  ApiClient? _api;
  List<String> _ids = const [];
  bool _loaded = false;
  Future<void>? _loading;

  List<String> get ids => _ids;
  bool isPinned(String id) => _ids.contains(id);

  /// Pin position (0 = top) or null when not pinned.
  int? rankOf(String id) {
    final i = _ids.indexOf(id);
    return i < 0 ? null : i;
  }

  void attach(ApiClient api) => _api = api;

  /// Loads the doctor's pins once per session (background; lists render
  /// immediately and re-sort when this lands).
  Future<void> ensureLoaded() {
    if (_loaded) return Future.value();
    return _loading ??= _load().whenComplete(() => _loading = null);
  }

  Future<void> _load() async {
    final api = _api;
    if (api == null) return;
    try {
      final res = await api.get<List<String>>(
        '/api/users/me',
        parser: (json) {
          final user = json['user'];
          final raw = user is Map ? user['pinnedChats'] : null;
          return raw is List ? raw.map((e) => e.toString()).toList() : <String>[];
        },
      );
      _ids = List.unmodifiable(res.data ?? const <String>[]);
      _loaded = true;
      notifyListeners();
    } catch (_) {
      // Lists still work unpinned; tried again on the next open.
    }
  }

  /// Pin or unpin [id]; the server answers with the full list.
  Future<void> setPinned(String id, bool pinned) async {
    final api = _api;
    if (api == null) return;
    final before = _ids;
    _ids = List.unmodifiable(pinned ? [id, ...before.where((x) => x != id)] : before.where((x) => x != id));
    notifyListeners();
    try {
      final res = await api.put<List<String>>(
        '/api/users/me/pins',
        data: {'targetId': id, 'pinned': pinned},
        parser: (json) {
          final raw = json['pinnedChats'];
          return raw is List ? raw.map((e) => e.toString()).toList() : <String>[];
        },
      );
      _ids = List.unmodifiable(res.data ?? _ids);
      _loaded = true;
      notifyListeners();
    } catch (_) {
      _ids = before;
      notifyListeners();
      rethrow;
    }
  }

  /// Pinned items first (in pin order), the rest keep their order.
  List<T> sortPinnedFirst<T>(List<T> items, String Function(T) idOf) {
    if (_ids.isEmpty) return items;
    final indexed = items.asMap().entries.toList();
    indexed.sort((a, b) {
      final ra = rankOf(idOf(a.value));
      final rb = rankOf(idOf(b.value));
      if (ra != null && rb != null) return ra.compareTo(rb);
      if (ra != null) return -1;
      if (rb != null) return 1;
      return a.key.compareTo(b.key);
    });
    return [for (final e in indexed) e.value];
  }

  /// Clears pins at sign-out (next account loads its own).
  void reset() {
    _ids = const [];
    _loaded = false;
    notifyListeners();
  }

  @visibleForTesting
  void seedForTest(List<String> ids) {
    _ids = List.unmodifiable(ids);
    _loaded = true;
    notifyListeners();
  }
}

/// Long-press menu on a chat row: pin to top / unpin.
Future<void> showPinChatSheet(BuildContext context, {required String id, required String name}) async {
  final pinned = PinnedChats.instance.isPinned(id);
  final action = await showModalBottomSheet<bool>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: Theme.of(ctx).textTheme.titleMedium),
          ),
          ListTile(
            key: const Key('pin-toggle'),
            leading: Icon(pinned ? Icons.push_pin_outlined : Icons.push_pin),
            title: Text(pinned ? 'Unpin' : 'Pin to top'),
            onTap: () => Navigator.pop(ctx, !pinned),
          ),
        ],
      ),
    ),
  );
  if (action == null || !context.mounted) return;
  try {
    await PinnedChats.instance.setPinned(id, action);
  } catch (e) {
    if (!context.mounted) return;
    final msg = '$e'.contains('up to') ? 'You can pin up to ${PinnedChats.maxPins} chats' : 'Could not update pins';
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
  }
}
