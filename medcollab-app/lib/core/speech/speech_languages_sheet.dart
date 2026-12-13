import 'package:flutter/material.dart';
import 'package:medcollab_app/core/speech/speech_languages.dart';
import 'package:medcollab_app/core/theme/app_colors.dart';
import 'package:medcollab_app/core/theme/app_text_styles.dart';

/// Choose the languages you speak (beta 12-13, items 6 / 11). The first one
/// ticked is the primary; with two or more, recognition follows the
/// language being spoken (Android 14+), including mixed sentences.
Future<void> showSpeechLanguagesSheet(BuildContext context) async {
  final langs = SpeechLanguages.instance;
  await langs.load();
  if (!context.mounted) return;
  final chosen = [...langs.tags];
  await showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setState) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.8),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 4),
                child: Text('Voice & transcript languages', style: AppTextStyles.screenTitle.copyWith(fontSize: 16)),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                child: Text(
                  'Tick every language you speak. Vocle recognises which one you are using and '
                  'writes mixed sentences as you said them. The first is your main language. '
                  'Recognition runs on your phone; missing languages may need a download in '
                  'Android settings (Google › Speech).',
                  style: AppTextStyles.caption.copyWith(color: AppColors.textMuted),
                ),
              ),
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final (tag, label) in SpeechLanguages.options)
                      CheckboxListTile(
                        key: Key('speech-lang-$tag'),
                        value: chosen.contains(tag),
                        title: Text(label),
                        subtitle: chosen.isNotEmpty && chosen.first == tag ? const Text('Main language') : null,
                        onChanged: (on) => setState(() {
                          if (on == true) {
                            chosen.add(tag);
                          } else if (chosen.length > 1) {
                            chosen.remove(tag);
                          }
                        }),
                      ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                child: FilledButton(
                  key: const Key('speech-lang-save'),
                  onPressed: () async {
                    await langs.set(chosen);
                    if (ctx.mounted) Navigator.pop(ctx);
                  },
                  child: const Text('Save'),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}
