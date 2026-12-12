import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Languages a doctor speaks, for voice notes, Needl Voice transcripts and
/// the voice assistant (beta 12-13, items 6 / 11).
///
/// The first is the primary language. With two or more, Android 14+
/// recognises which language is being spoken and switches inside one clip,
/// so mixed speech ("BP 140/90 irukku, start amlodipine") is written as it
/// was said instead of being forced into English words.
class SpeechLanguages extends ChangeNotifier {
  SpeechLanguages._();

  static final SpeechLanguages instance = SpeechLanguages._();

  static const _key = 'vocle_speech_languages';

  /// Indian languages Android's recognisers support (BCP-47), English first.
  static const options = <(String tag, String label)>[
    ('en-IN', 'English (India)'),
    ('hi-IN', 'Hindi'),
    ('ta-IN', 'Tamil'),
    ('te-IN', 'Telugu'),
    ('kn-IN', 'Kannada'),
    ('ml-IN', 'Malayalam'),
    ('mr-IN', 'Marathi'),
    ('bn-IN', 'Bengali'),
    ('gu-IN', 'Gujarati'),
    ('pa-IN', 'Punjabi'),
    ('ur-IN', 'Urdu'),
  ];

  static String labelOf(String tag) =>
      options.firstWhere((o) => o.$1 == tag, orElse: () => (tag, tag)).$2;

  List<String> _tags = const ['en-IN'];
  bool _loaded = false;

  /// Primary first. Never empty.
  List<String> get tags => _tags;
  String get primary => _tags.first;

  Future<void> load() async {
    if (_loaded) return;
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getStringList(_key);
      if (saved != null && saved.isNotEmpty) _tags = List.unmodifiable(saved);
    } catch (_) {}
    _loaded = true;
    notifyListeners();
  }

  Future<void> set(List<String> tags) async {
    final clean = tags.where((t) => options.any((o) => o.$1 == t)).toSet().toList();
    _tags = List.unmodifiable(clean.isEmpty ? const ['en-IN'] : clean);
    notifyListeners();
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setStringList(_key, _tags);
    } catch (_) {}
  }

  @visibleForTesting
  void resetForTest() {
    _tags = const ['en-IN'];
    _loaded = false;
  }
}
