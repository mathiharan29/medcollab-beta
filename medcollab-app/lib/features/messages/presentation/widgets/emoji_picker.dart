import 'dart:async';

import 'package:flutter/material.dart';
import 'package:medcollab_app/core/theme/app_colors.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Emoji picker for the composer and reactions (REQ 12). No extra package:
/// a curated, tabbed set plus "Recent", which is remembered on the device.
class EmojiCatalog {
  static const categories = <(String, IconData, List<String>)>[
    ('Clinical', Icons.medical_services_outlined, [
      '👍', '🙏', '✅', '❌', '⚠️', '🚨', '🆘', '⏰', '📌', '📋', '📝', '📎',
      '💉', '🩺', '💊', '🩹', '🩸', '🧪', '🧬', '🦠', '🏥', '🚑', '🛏️', '♿',
      '🫀', '🫁', '🧠', '🦴', '🦷', '👁️', '🩻', '🌡️', '😷', '🤒', '🤕', '🤧',
      '➡️', '⬅️', '⬆️', '⬇️', '🔁', '❓', '❗', '💯', '🆗', '🆕', '🔴', '🟢',
    ]),
    ('Smileys', Icons.emoji_emotions_outlined, [
      '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '🙂', '😉', '😍',
      '🥰', '😘', '😋', '😎', '🤓', '🧐', '🤔', '🤨', '😐', '😑', '😶', '🙄',
      '😏', '😬', '😌', '😴', '🥱', '😪', '😮', '😯', '😲', '😳', '🥺', '😢',
      '😭', '😤', '😠', '😡', '🤯', '😱', '😨', '😰', '😥', '🤗', '🤭', '🫡',
    ]),
    ('Gestures', Icons.back_hand_outlined, [
      '👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇',
      '☝️', '✋', '🤚', '🖐️', '🖖', '👋', '🤝', '👏', '🙌', '👐', '🤲', '🙏',
      '💪', '✍️', '🫶', '👀', '🧑‍⚕️', '👨‍⚕️', '👩‍⚕️', '🧑‍🔬', '🧑‍🎓', '🏃', '🚶', '🧘',
    ]),
    ('Symbols', Icons.favorite_border, [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💔', '❣️', '💕', '💞',
      '🔥', '⭐', '🌟', '✨', '⚡', '💥', '🎉', '🎊', '🏆', '🥇', '🎯', '📈',
      '📉', '📅', '🕐', '⌛', '☕', '🍵', '🍕', '🍔', '🌙', '☀️', '🌧️', '🔔',
    ]),
  ];

  static const _recentKey = 'emoji_recent_v1';

  static Future<List<String>> recent() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      return prefs.getStringList(_recentKey) ?? const [];
    } catch (_) {
      return const [];
    }
  }

  static Future<void> remember(String emoji) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final list = [emoji, ...(prefs.getStringList(_recentKey) ?? const [])
          .where((e) => e != emoji)];
      await prefs.setStringList(_recentKey, list.take(24).toList());
    } catch (_) {}
  }
}

/// Bottom sheet; returns the chosen emoji or null.
///
/// With [onPick] (beta 12-13, item 10) the sheet stays open: every tap is
/// applied at once (inserted into the message, or a reaction toggled) and the
/// doctor can pick several, then **Done**. [selected] marks emojis already
/// chosen (your current reactions); a tap on one of them unselects it.
Future<String?> showEmojiPickerSheet(
  BuildContext context, {
  void Function(String emoji)? onPick,
  Set<String> selected = const {},
}) async {
  final recent = await EmojiCatalog.recent();
  if (!context.mounted) return null;
  final picked = await showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    backgroundColor: AppColors.surfaceCard,
    builder: (ctx) => _EmojiSheet(recent: recent, onPick: onPick, selected: selected),
  );
  if (picked != null) await EmojiCatalog.remember(picked);
  return picked;
}

class _EmojiSheet extends StatefulWidget {
  const _EmojiSheet({required this.recent, this.onPick, this.selected = const {}});

  final List<String> recent;
  final void Function(String emoji)? onPick;
  final Set<String> selected;

  @override
  State<_EmojiSheet> createState() => _EmojiSheetState();
}

class _EmojiSheetState extends State<_EmojiSheet> {
  late final Set<String> _selected = {...widget.selected};
  int _picked = 0;

  bool get _multi => widget.onPick != null;

  void _tap(String e) {
    if (!_multi) {
      Navigator.pop(context, e);
      return;
    }
    widget.onPick!(e);
    unawaited(EmojiCatalog.remember(e));
    setState(() {
      _picked++;
      if (!_selected.remove(e)) _selected.add(e);
    });
  }

  @override
  Widget build(BuildContext context) {
    final recent = widget.recent;
    final tabs = <(String, IconData, List<String>)>[
      if (recent.isNotEmpty) ('Recent', Icons.history, recent),
      ...EmojiCatalog.categories,
    ];
    return SafeArea(
      child: SizedBox(
        height: MediaQuery.sizeOf(context).height * 0.45,
        child: DefaultTabController(
          length: tabs.length,
          child: Column(
            children: [
              if (_multi)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 8, 0),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          _picked == 0 ? 'Pick one or more' : '$_picked picked',
                          style: TextStyle(color: AppColors.textMuted, fontSize: 13),
                        ),
                      ),
                      TextButton(
                        key: const Key('emoji-done'),
                        onPressed: () => Navigator.pop(context),
                        child: const Text('Done'),
                      ),
                    ],
                  ),
                ),
              TabBar(
                isScrollable: true,
                tabAlignment: TabAlignment.start,
                labelColor: AppColors.tealDark,
                unselectedLabelColor: AppColors.textMuted,
                indicatorColor: AppColors.tealDark,
                tabs: [
                  for (final t in tabs)
                    Tab(
                      icon: Icon(t.$2, size: 20, semanticLabel: t.$1),
                      height: 40,
                    ),
                ],
              ),
              Expanded(
                child: TabBarView(
                  children: [
                    for (final t in tabs)
                      GridView.builder(
                        padding: const EdgeInsets.all(8),
                        gridDelegate:
                            const SliverGridDelegateWithMaxCrossAxisExtent(
                          maxCrossAxisExtent: 48,
                          mainAxisSpacing: 4,
                          crossAxisSpacing: 4,
                        ),
                        itemCount: t.$3.length,
                        itemBuilder: (_, i) {
                          final e = t.$3[i];
                          final on = _multi && _selected.contains(e);
                          return InkWell(
                            key: Key('emoji-$e'),
                            borderRadius: BorderRadius.circular(8),
                            onTap: () => _tap(e),
                            child: Container(
                              decoration: on
                                  ? BoxDecoration(
                                      color: AppColors.tealTint,
                                      borderRadius: BorderRadius.circular(8),
                                      border: Border.all(color: AppColors.tealDark),
                                    )
                                  : null,
                              alignment: Alignment.center,
                              child: Text(e,
                                  style: const TextStyle(fontSize: 26)),
                            ),
                          );
                        },
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
