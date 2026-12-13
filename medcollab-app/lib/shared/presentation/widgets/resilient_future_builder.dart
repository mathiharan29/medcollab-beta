import 'dart:async';

import 'package:flutter/material.dart';
import 'package:medcollab_app/core/theme/app_colors.dart';
import 'package:medcollab_app/core/theme/app_radius.dart';
import 'package:medcollab_app/core/theme/app_text_styles.dart';
import 'package:medcollab_app/shared/presentation/widgets/app_skeleton.dart';
import 'package:medcollab_app/shared/presentation/widgets/error_banner.dart';

/// A list screen's loader that never blanks the screen over one failed
/// request (beta 12-13 item 3, extended in 12-14 to every tab):
///
/// * the first load shows a skeleton;
/// * a refresh keeps the last good data on screen; if it fails, a small
///   "Couldn't refresh" bar with Retry appears above it;
/// * the first failure is retried once automatically after [autoRetryAfter];
/// * only when nothing has ever loaded is an error shown, with Retry.
class ResilientFutureBuilder<T> extends StatefulWidget {
  const ResilientFutureBuilder({
    required this.future,
    required this.onRetry,
    required this.builder,
    required this.errorMessage,
    this.keyPrefix = 'list',
    this.autoRetryAfter = const Duration(seconds: 2),
    this.errorAction,
    super.key,
  });

  final Future<T> future;
  final VoidCallback onRetry;

  /// [staleBar] is non-null when [data] is the last good result and the
  /// latest refresh failed: show it above the list.
  final Widget Function(BuildContext context, T data, Widget? staleBar) builder;
  final String errorMessage;

  /// Keys: `<prefix>-retry` (error Retry button), `<prefix>-stale-bar`.
  final String keyPrefix;
  final Duration autoRetryAfter;

  /// Extra button under Retry on the error screen (e.g. "New group").
  final Widget? errorAction;

  @override
  State<ResilientFutureBuilder<T>> createState() => _ResilientFutureBuilderState<T>();
}

class _ResilientFutureBuilderState<T> extends State<ResilientFutureBuilder<T>> {
  T? _last;
  bool _hasLast = false;
  bool _autoRetried = false;
  Timer? _retryTimer;

  @override
  void dispose() {
    _retryTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<T>(
      future: widget.future,
      builder: (context, snapshot) {
        if (snapshot.hasData) {
          _last = snapshot.data;
          _hasLast = true;
          _autoRetried = false;
        }
        final failed = snapshot.hasError && snapshot.connectionState == ConnectionState.done;
        if (failed && !_autoRetried) {
          _autoRetried = true;
          _retryTimer?.cancel();
          _retryTimer = Timer(widget.autoRetryAfter, () {
            if (mounted) widget.onRetry();
          });
        }
        if (!snapshot.hasData && !_hasLast) {
          if (!failed) return const AppListSkeleton();
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(AppGaps.screenH),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  ErrorBanner(message: widget.errorMessage),
                  const SizedBox(height: 8),
                  Text(
                    'Check your connection. Vocle tries again by itself.',
                    textAlign: TextAlign.center,
                    style: AppTextStyles.caption,
                  ),
                  const SizedBox(height: AppGaps.sectionGap),
                  FilledButton.icon(
                    key: Key('${widget.keyPrefix}-retry'),
                    onPressed: widget.onRetry,
                    icon: const Icon(Icons.refresh, size: 18),
                    label: const Text('Retry'),
                  ),
                  if (widget.errorAction != null) ...[
                    const SizedBox(height: 8),
                    widget.errorAction!,
                  ],
                ],
              ),
            ),
          );
        }
        final data = snapshot.hasData ? snapshot.data as T : _last as T;
        final staleBar = failed && !snapshot.hasData
            ? Material(
                key: Key('${widget.keyPrefix}-stale-bar'),
                color: AppColors.statusWarnTint,
                borderRadius: BorderRadius.circular(10),
                child: ListTile(
                  dense: true,
                  leading: Icon(Icons.cloud_off_outlined, color: AppColors.statusWarning, size: 20),
                  title: Text("Couldn't refresh — showing your last list", style: AppTextStyles.caption),
                  trailing: TextButton(onPressed: widget.onRetry, child: const Text('Retry')),
                ),
              )
            : null;
        return widget.builder(context, data, staleBar);
      },
    );
  }
}
