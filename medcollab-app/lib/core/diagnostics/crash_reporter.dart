import 'dart:async';
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

/// Beta 12-14 (item 4): the app had no crash reporting, so "pages crash"
/// could not be diagnosed. Uncaught Flutter / Dart errors are sent to Vocle
/// (`POST /api/support/crash`, signed-in doctors only) with the screen they
/// happened on. In release builds a broken widget shows a short message
/// instead of a grey box.
class CrashReporter {
  CrashReporter._();
  static final CrashReporter instance = CrashReporter._();

  /// Sends one report; set at startup (kept as a hook so tests stay
  /// plugin- and network-free). Returns normally even when offline.
  Future<void> Function(Map<String, Object?> report)? send;

  /// Current screen (route) for the report.
  String Function()? currentScreen;

  /// App version label for the report.
  String Function()? appVersion;

  static const maxPerSession = 20;
  final _sent = <String>{};
  int _count = 0;

  /// Reports queued before [send] was ready (errors during startup).
  final _pending = <Map<String, Object?>>[];

  void install() {
    final previous = FlutterError.onError;
    FlutterError.onError = (details) {
      if (kDebugMode) {
        (previous ?? FlutterError.presentError)(details);
      }
      record(details.exception, details.stack, fatal: false, context: details.context?.toDescription());
    };
    PlatformDispatcher.instance.onError = (error, stack) {
      record(error, stack, fatal: true);
      return true; // handled: keep the app running
    };
    if (kReleaseMode) {
      ErrorWidget.builder = (details) => const _BrokenWidget();
    }
  }

  /// Records an error (also usable from catch blocks that want a report).
  void record(Object error, StackTrace? stack, {bool fatal = false, String? context}) {
    try {
      final message = '${error.runtimeType}: $error'.split('\n').take(4).join('\n');
      final frames = (stack ?? StackTrace.empty).toString().split('\n').where((l) => l.trim().isNotEmpty).take(25).join('\n');
      final key = '$message|${frames.split('\n').take(3).join('|')}';
      if (_sent.contains(key) || _count >= maxPerSession) return;
      _sent.add(key);
      _count++;
      final report = <String, Object?>{
        'message': message.length > 500 ? message.substring(0, 500) : message,
        'stack': [if (context != null) 'context: $context', frames].join('\n'),
        'screen': _safe(currentScreen) ?? '',
        'appVersion': _safe(appVersion) ?? '',
        'platform': kIsWeb ? 'web' : Platform.operatingSystem,
        'fatal': fatal,
      };
      final s = send;
      if (s == null) {
        if (_pending.length < 5) _pending.add(report);
        return;
      }
      unawaited(s(report).catchError((Object _) {}));
    } catch (_) {
      // Reporting must never throw.
    }
  }

  /// Sends reports recorded before sign-in / before [send] was set.
  void flush() {
    final s = send;
    if (s == null) return;
    for (final r in List.of(_pending)) {
      unawaited(s(r).catchError((Object _) {}));
    }
    _pending.clear();
  }

  static String? _safe(String Function()? f) {
    try {
      return f?.call();
    } catch (_) {
      return null;
    }
  }

  @visibleForTesting
  void resetForTest() {
    _sent.clear();
    _count = 0;
    _pending.clear();
    send = null;
  }
}

class _BrokenWidget extends StatelessWidget {
  const _BrokenWidget();

  @override
  Widget build(BuildContext context) {
    return const Padding(
      padding: EdgeInsets.all(12),
      child: Text(
        'Something went wrong showing this. Go back and open it again — the Vocle team has been notified.',
        style: TextStyle(fontSize: 13, color: Color(0xFF8A94A6)),
      ),
    );
  }
}
