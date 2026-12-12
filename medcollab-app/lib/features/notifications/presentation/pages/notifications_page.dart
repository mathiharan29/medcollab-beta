import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import 'package:medcollab_app/core/di/app_dependencies.dart';
import 'package:medcollab_app/core/router/app_routes.dart';
import 'package:medcollab_app/core/theme/app_colors.dart';
import 'package:medcollab_app/core/theme/app_radius.dart';
import 'package:medcollab_app/core/theme/app_text_styles.dart';
import 'package:medcollab_app/features/notifications/data/models/notification_model.dart';
import 'package:medcollab_app/features/notifications/presentation/cubit/notifications_cubit.dart';
import 'package:medcollab_app/features/notifications/presentation/utils/alert_grouping.dart';
import 'package:medcollab_app/features/notifications/presentation/widgets/alert_card.dart';
import 'package:medcollab_app/shared/presentation/widgets/app_empty_state.dart';
import 'package:medcollab_app/shared/presentation/widgets/app_skeleton.dart';
import 'package:medcollab_app/shared/presentation/widgets/error_banner.dart';

class NotificationsPage extends StatelessWidget {
  const NotificationsPage({super.key});

  @override
  Widget build(BuildContext context) {
    return BlocProvider(
      create: (_) => NotificationsCubit(
        repository: AppDependencies.instance.notificationRepository,
        socketClient: AppDependencies.instance.socketClient,
        badgeCubit: AppDependencies.instance.notificationBadgeCubit,
      ),
      child: const _NotificationsView(),
    );
  }
}

/// Beta 12-12 (item 4): a swipe on Alerts moves between its filters
/// (All → Mentions → Channels → Handoffs), like Messages and Handoffs do,
/// instead of jumping to the next main page. Swiping again from the first /
/// last filter continues to the neighbouring main page.
class _NotificationsView extends StatefulWidget {
  const _NotificationsView();

  static const _visibleFilters = [
    NotificationFilter.all,
    NotificationFilter.mentions,
    NotificationFilter.channels,
    NotificationFilter.handoffs,
  ];

  @override
  State<_NotificationsView> createState() => _NotificationsViewState();
}

class _NotificationsViewState extends State<_NotificationsView> {
  static const _visibleFilters = _NotificationsView._visibleFilters;
  late final PageController _pages;

  @override
  void initState() {
    super.initState();
    final current = context.read<NotificationsCubit>().state.filter;
    _pages = PageController(initialPage: _indexOf(current));
  }

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  int _indexOf(NotificationFilter f) {
    final i = _visibleFilters.indexOf(f);
    return i < 0 ? 0 : i;
  }

  void _selectFilter(NotificationFilter f) {
    context.read<NotificationsCubit>().setFilter(f);
    if (_pages.hasClients && (_pages.page?.round() ?? -1) != _indexOf(f)) {
      _pages.animateToPage(
        _indexOf(f),
        duration: const Duration(milliseconds: 240),
        curve: Curves.easeOutCubic,
      );
    }
  }

  Widget _alertList(BuildContext context, NotificationsState state, NotificationFilter filter) {
    final items = state.visibleFor(filter);
    if (items.isEmpty) {
      return const AppEmptyState(
        icon: Icons.notifications_none_outlined,
        title: 'All caught up',
        subtitle: 'Mentions, replies, handoffs, and invites appear here.',
      );
    }
    final sections = _groupByDay(items);
    return RefreshIndicator(
      onRefresh: () => context.read<NotificationsCubit>().load(),
      child: ListView.builder(
        key: PageStorageKey('alerts-${filter.name}'),
        padding: const EdgeInsets.fromLTRB(
          AppGaps.screenH,
          4,
          AppGaps.screenH,
          AppGaps.sectionGap,
        ),
        itemCount: sections.length,
        itemBuilder: (context, index) {
          final section = sections[index];
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: EdgeInsets.only(top: index == 0 ? 0 : 16, bottom: 8),
                child: Text(section.label, style: AppTextStyles.sectionLabel),
              ),
              ...section.items.map(
                (g) => Padding(
                  padding: const EdgeInsets.only(bottom: AppGaps.itemGap + 2),
                  child: _AlertTile(group: g),
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.backgroundApp,
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(
                AppGaps.screenH,
                12,
                8,
                8,
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Text('Alerts', style: AppTextStyles.screenTitle),
                  ),
                  IconButton(
                    tooltip: 'Settings',
                    onPressed: () =>
                        context.push(AppRoutes.notificationSettings),
                    icon: Icon(
                      Icons.settings_outlined,
                      color: AppColors.textSecondary,
                    ),
                  ),
                  BlocBuilder<NotificationsCubit, NotificationsState>(
                    builder: (context, state) {
                      if (state.unreadCount == 0) {
                        return const SizedBox.shrink();
                      }
                      return TextButton(
                        key: const Key('alerts-mark-all-read'),
                        style: TextButton.styleFrom(
                          shape: const StadiumBorder(),
                          padding: const EdgeInsets.symmetric(horizontal: 14),
                          minimumSize: const Size(0, 34),
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          backgroundColor: AppColors.tealTint,
                          foregroundColor: AppColors.tealDark,
                        ),
                        onPressed: () =>
                            context.read<NotificationsCubit>().markAllRead(),
                        child: Text(
                          'Mark all read',
                          style: AppTextStyles.caption.copyWith(
                            fontSize: 13,
                            color: AppColors.tealDark,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      );
                    },
                  ),
                ],
              ),
            ),
            SizedBox(
              height: 44,
              child: BlocBuilder<NotificationsCubit, NotificationsState>(
                buildWhen: (p, n) => p.filter != n.filter,
                builder: (context, state) {
                  return ListView(
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.symmetric(
                      horizontal: AppGaps.screenH,
                    ),
                    children: [
                      for (final f in _visibleFilters) ...[
                        _FilterPill(
                          key: Key('alerts-filter-${f.name}'),
                          label: _filterLabel(f),
                          selected: state.filter == f,
                          onTap: () => _selectFilter(f),
                        ),
                        const SizedBox(width: 8),
                      ],
                    ],
                  );
                },
              ),
            ),
            const SizedBox(height: 8),
            Expanded(
              child: BlocBuilder<NotificationsCubit, NotificationsState>(
                builder: (context, state) {
                  if (state.isLoading) return const AppListSkeleton();
                  if (state.error != null) {
                    return Center(child: ErrorBanner(message: state.error!));
                  }
                  return PageView.builder(
                    key: const Key('alerts-filter-pages'),
                    controller: _pages,
                    itemCount: _visibleFilters.length,
                    onPageChanged: (i) => context
                        .read<NotificationsCubit>()
                        .setFilter(_visibleFilters[i]),
                    itemBuilder: (context, i) =>
                        _alertList(context, state, _visibleFilters[i]),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }

  String _filterLabel(NotificationFilter f) => switch (f) {
        NotificationFilter.all => 'All',
        NotificationFilter.mentions => 'Mentions',
        NotificationFilter.channels => 'Channels',
        NotificationFilter.handoffs => 'Handoffs',
        NotificationFilter.invites => 'Invites',
        NotificationFilter.announcements => 'Announcements',
      };

  List<_AlertSection> _groupByDay(List<AppNotificationModel> items) {
    final now = DateTime.now();
    final todayStart = DateTime(now.year, now.month, now.day);
    final today = <AlertGroup>[];
    final earlier = <AlertGroup>[];

    // One row per chat; the row sits in the section of its newest alert.
    for (final g in groupAlerts(items)) {
      final created = g.latest.createdAt?.toLocal();
      if (created != null && !created.isBefore(todayStart)) {
        today.add(g);
      } else {
        earlier.add(g);
      }
    }

    return [
      if (today.isNotEmpty) _AlertSection(label: 'TODAY', items: today),
      if (earlier.isNotEmpty) _AlertSection(label: 'EARLIER', items: earlier),
    ];
  }
}

class _AlertSection {
  const _AlertSection({required this.label, required this.items});

  final String label;
  final List<AlertGroup> items;
}

class _FilterPill extends StatelessWidget {
  const _FilterPill({
    super.key,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  // Beta 12-12 (item 3): the horizontal list stretched every pill to the
  // strip's full height with top-padded text (labels sat high) and a 0.5 px
  // outline that rendered unevenly. Now a fixed-height stadium shape, label
  // centred, a crisp 1 px outline, and the same pill used for every filter.
  static const double height = 34;

  @override
  Widget build(BuildContext context) {
    final shape = StadiumBorder(
      side: selected
          ? BorderSide.none
          : BorderSide(color: AppColors.borderDefault),
    );
    return Center(
      child: SizedBox(
        height: height,
        child: Material(
          color: selected ? AppColors.actionFill : AppColors.surfaceCard,
          shape: shape,
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            customBorder: shape,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Center(
                widthFactor: 1,
                child: Text(
                  label,
                  maxLines: 1,
                  style: AppTextStyles.caption.copyWith(
                    fontSize: 13,
                    height: 1.2,
                    letterSpacing: 0.1,
                    fontWeight: selected ? FontWeight.w700 : FontWeight.w600,
                    color: selected ? AppColors.textOnDark : AppColors.textSecondary,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _AlertTile extends StatelessWidget {
  const _AlertTile({required this.group});

  final AlertGroup group;

  AppNotificationModel get notification => group.latest;
  bool get _groupUnread => group.unreadCount > 0;

  @override
  Widget build(BuildContext context) {
    return AlertCard(
      notification: notification,
      groupCount: group.count,
      groupUnread: group.unreadCount,
      unreadOverride: _groupUnread,
      onTap: () => _open(context),
      onLongPress: () => _showMenu(context),
    );
  }

  /// Opening (or marking) a grouped row clears every alert in it.
  Future<void> _markRowRead(NotificationsCubit cubit) async {
    if (!_groupUnread) return;
    final channelId = group.channelId;
    if (group.isGrouped && channelId != null) {
      await cubit.markChannelRead(channelId);
    } else {
      for (final n in group.items.where((n) => !n.read)) {
        await cubit.markRead(n);
      }
    }
  }

  Future<void> _showMenu(BuildContext context) async {
    final cubit = context.read<NotificationsCubit>();
    final action = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (_groupUnread)
              ListTile(
                leading: const Icon(Icons.mark_email_read_outlined),
                title: const Text('Mark read'),
                onTap: () => Navigator.pop(ctx, 'read'),
              )
            else
              ListTile(
                leading: const Icon(Icons.mark_email_unread_outlined),
                title: const Text('Mark unread'),
                onTap: () => Navigator.pop(ctx, 'unread'),
              ),
          ],
        ),
      ),
    );
    if (action == 'read') {
      await _markRowRead(cubit);
    } else if (action == 'unread') {
      await cubit.markUnread(notification);
    }
  }

  void _open(BuildContext context) {
    final cubit = context.read<NotificationsCubit>();
    final meta = notification.metadata;

    unawaited(_markRowRead(cubit));

    if (meta.handoffId != null && meta.spaceId != null) {
      context.push(
        AppRoutes.spaceHandoffDetailPath(meta.spaceId!, meta.handoffId!),
      );
    } else if (meta.voiceMode && meta.channelId != null) {
      context.push(AppRoutes.needlVoicePath(meta.channelId!));
    } else if (meta.channelId != null &&
        (meta.spaceId == null || meta.spaceId!.isEmpty)) {
      context.push(AppRoutes.dmPath(meta.channelId!));
    } else if (meta.channelId != null && meta.spaceId != null) {
      context.push(
        AppRoutes.channelPath(meta.spaceId!, meta.channelId!),
      );
    } else if (meta.spaceId != null) {
      context.push(AppRoutes.spaceDetailPath(meta.spaceId!));
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Nothing to open for this notification')),
      );
    }
  }
}
