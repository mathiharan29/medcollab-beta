import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:medcollab_app/core/chat/pinned_chats.dart';
import 'package:medcollab_app/core/constants/socket_events.dart';
import 'package:medcollab_app/core/di/app_dependencies.dart';
import 'package:medcollab_app/core/notifications/grouped_message_notification.dart';
import 'package:medcollab_app/core/presence/presence_cubit.dart';
import 'package:medcollab_app/core/realtime/hub_refresh_signal.dart';
import 'package:medcollab_app/core/realtime/typing_presence.dart';
import 'package:medcollab_app/core/router/app_routes.dart';
import 'package:medcollab_app/core/router/dm_navigation.dart';
import 'package:medcollab_app/core/theme/app_colors.dart';
import 'package:medcollab_app/core/theme/app_radius.dart';
import 'package:medcollab_app/core/theme/app_text_styles.dart';
import 'package:medcollab_app/features/messages/data/models/message_request_model.dart';
import 'package:medcollab_app/features/channels/presentation/widgets/create_channel_dialog.dart';
import 'package:medcollab_app/features/spaces/data/models/channel_model.dart';
import 'package:medcollab_app/features/spaces/data/models/last_message_preview.dart';
import 'package:medcollab_app/features/spaces/data/models/space_model.dart';
import 'package:medcollab_app/features/spaces/presentation/widgets/create_space_dialog.dart';
import 'package:medcollab_app/features/spaces/presentation/widgets/space_invite_share_sheet.dart';
import 'package:medcollab_app/shared/presentation/widgets/app_fab.dart';
import 'package:medcollab_app/features/notifications/presentation/utils/notification_unread_utils.dart';
import 'package:medcollab_app/shared/presentation/widgets/app_avatar.dart';
import 'package:medcollab_app/shared/presentation/widgets/app_empty_state.dart';
import 'package:medcollab_app/shared/presentation/widgets/app_skeleton.dart';
import 'package:medcollab_app/shared/presentation/widgets/dm_row.dart';
import 'package:medcollab_app/shared/presentation/widgets/error_banner.dart';
import 'package:medcollab_app/shared/presentation/widgets/group_photo.dart';
import 'package:medcollab_app/shared/presentation/widgets/group_row.dart';
import 'package:medcollab_app/shared/presentation/widgets/resilient_future_builder.dart';
import 'package:medcollab_app/shared/presentation/widgets/subgroup_row.dart';

/// Parts of the hub that reload independently (issue 2).
enum _Part {
  spaces,
  dms,
  requests,
  unread;

  static const all = {spaces, dms, requests, unread};
}

/// Messages hub: Group → subgroups, plus Direct (brief SCREEN 2–3).
class MessagesHubPage extends StatefulWidget {
  const MessagesHubPage({super.key});

  @override
  State<MessagesHubPage> createState() => _MessagesHubPageState();
}

class _MessagesHubPageState extends State<MessagesHubPage>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;
  late Future<List<SpaceModel>> _spacesFuture;
  late Future<List<ChannelModel>> _dmsFuture;
  late Future<List<MessageRequestModel>> _pendingRequestsFuture;
  late Future<Set<String>> _draftIdsFuture;
  late Future<Map<String, int>> _unreadByChannelFuture;

  final List<StreamSubscription<Object?>> _refreshSubs = [];
  Timer? _refreshDebounce;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 3, vsync: this);
    _reload();
    // This page stays alive in the bottom-tab shell, so it must refresh
    // itself when DMs / groups change (request accepted, new message, group
    // joined/left, chat closed, tab re-shown). Otherwise the lists stayed
    // stale until an app restart (sanity F1).
    final socket = AppDependencies.instance.socketClient;
    _refreshSubs.addAll([
      HubRefreshSignal.stream.listen((_) => _scheduleRefresh(_Part.all)),
      // Alerts read (chat opened, notification shade, Alerts tab): the
      // per-chat unread counts here come from the same alerts.
      AppDependencies.instance.notificationBadgeCubit.stream
          .listen((_) => _scheduleRefresh({_Part.unread})),
      // Issue 2: refresh only what an event changes. Every message used to
      // re-fetch groups, DMs, requests and alerts together — four requests
      // competing with the chat the doctor was opening.
      socket.onMapEvent(SocketEvents.newMessage).listen((m) {
        final space = m['spaceId']?.toString() ?? '';
        final isGroup = space.isNotEmpty && space != 'null';
        _scheduleRefresh({isGroup ? _Part.spaces : _Part.dms, _Part.unread});
      }),
      socket.onMapEvent(SocketEvents.newNotification).listen((n) {
        final type = n['type']?.toString() ?? '';
        _scheduleRefresh({
          _Part.unread,
          if (type.contains('request')) ...{_Part.requests, _Part.dms},
          if (type.contains('invite') || type.contains('space')) _Part.spaces,
        });
      }),
      socket
          .onMapEvent(SocketEvents.spaceMemberJoined)
          .listen((_) => _scheduleRefresh({_Part.spaces})),
      socket
          .onMapEvent(SocketEvents.spaceMemberLeft)
          .listen((_) => _scheduleRefresh({_Part.spaces})),
    ]);
  }

  final Set<_Part> _pending = {};

  /// Coalesces bursts (e.g. several messages arriving) into one reload of
  /// just the parts they touched.
  void _scheduleRefresh(Set<_Part> parts) {
    _pending.addAll(parts);
    _refreshDebounce?.cancel();
    _refreshDebounce = Timer(const Duration(milliseconds: 350), () {
      if (!mounted) return;
      final parts = Set.of(_pending);
      _pending.clear();
      _reload(parts);
    });
  }

  void _reload([Set<_Part> parts = _Part.all]) {
    final deps = AppDependencies.instance;
    unawaited(PinnedChats.instance.ensureLoaded());
    setState(() {
      if (parts.contains(_Part.spaces)) {
        _spacesFuture = deps.spaceRepository.getMySpaces();
        // Warm the newest group chats so they open instantly (issue 2).
        unawaited(_spacesFuture.then((spaces) => deps.chatPrefetcher.warm(
              spaces.expand((s) => s.channels),
              max: 4,
            )).catchError((_) {}));
      }
      if (parts.contains(_Part.dms)) {
        _dmsFuture = deps.channelRepository.getMyDMs();
        unawaited(_dmsFuture
            .then((dms) => deps.chatPrefetcher.warm(dms))
            .catchError((_) {}));
      }
      if (parts.contains(_Part.requests)) {
        _pendingRequestsFuture = deps.messageRequestRepository
            .listRequests(direction: 'received', status: 'pending')
            .catchError((_) => <MessageRequestModel>[]);
      }
      _draftIdsFuture = deps.draftMessageService
          .draftChannelIds()
          .catchError((_) => <String>{});
      if (parts.contains(_Part.unread)) {
        _unreadByChannelFuture = _loadUnreadByChannel();
      }
    });
  }

  Future<Map<String, int>> _loadUnreadByChannel() async {
    try {
      final page = await AppDependencies.instance.notificationRepository
          .getRecentNotificationsShared();
      final counts = unreadCountsByChannel(page.notifications);
      // Chats with nothing unread lose their shade history (beta 12-13 item 1).
      unawaited(GroupedMessageNotification.pruneRead(
        {for (final e in counts.entries) if (e.value > 0) e.key},
      ));
      return counts;
    } catch (_) {
      return const {};
    }
  }

  @override
  void dispose() {
    _refreshDebounce?.cancel();
    for (final sub in _refreshSubs) {
      unawaited(sub.cancel());
    }
    _tabController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.backgroundApp,
      body: Column(
        children: [
          _MessagesHeader(
            tabController: _tabController,
            onSearch: () => context.push(AppRoutes.search),
            onCompose: () => context.push(AppRoutes.startDm),
          ),
          Expanded(
            // Re-sort the lists when a chat is pinned / unpinned (item 15).
            child: ListenableBuilder(
              listenable: PinnedChats.instance,
              builder: (context, _) => TabBarView(
              controller: _tabController,
              children: [
                _DirectTab(
                  dmsFuture: _dmsFuture,
                  pendingRequestsFuture: _pendingRequestsFuture,
                  draftIdsFuture: _draftIdsFuture,
                  unreadByChannelFuture: _unreadByChannelFuture,
                  onReload: _reload,
                ),
                _NeedlTab(
                  dmsFuture: _dmsFuture,
                  draftIdsFuture: _draftIdsFuture,
                  unreadByChannelFuture: _unreadByChannelFuture,
                  onReload: _reload,
                ),
                _GroupsTab(
                  spacesFuture: _spacesFuture,
                  draftIdsFuture: _draftIdsFuture,
                  unreadByChannelFuture: _unreadByChannelFuture,
                  onReload: _reload,
                ),
              ],
            ),
            ),
          ),
        ],
      ),
    );
  }
}

class _MessagesHeader extends StatelessWidget {
  const _MessagesHeader({
    required this.tabController,
    required this.onSearch,
    required this.onCompose,
  });

  final TabController tabController;
  final VoidCallback onSearch;
  final VoidCallback onCompose;

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      // Card-coloured header: icon colour follows the theme (REQ 6).
      value: (AppColors.isDark
              ? SystemUiOverlayStyle.light
              : SystemUiOverlayStyle.dark)
          .copyWith(statusBarColor: Colors.transparent),
      child: Material(
        color: AppColors.surfaceCard,
        child: Column(
          children: [
            SizedBox(height: top),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                AppGaps.screenH,
                8,
                4,
                0,
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Text('Messages', style: AppTextStyles.screenTitle),
                  ),
                  IconButton(
                    tooltip: 'Search',
                    onPressed: onSearch,
                    icon: Icon(
                      Icons.search,
                      color: AppColors.textPrimary,
                    ),
                  ),
                  IconButton(
                    tooltip: 'New message',
                    onPressed: onCompose,
                    icon: Icon(
                      Icons.edit_square,
                      color: AppColors.textPrimary,
                    ),
                  ),
                ],
              ),
            ),
            TabBar(
              controller: tabController,
              labelColor: AppColors.textPrimary,
              unselectedLabelColor: AppColors.textMuted,
              labelStyle: AppTextStyles.cardTitle.copyWith(
                fontWeight: FontWeight.w600,
                fontSize: 14,
              ),
              unselectedLabelStyle: AppTextStyles.cardTitle.copyWith(
                fontWeight: FontWeight.w400,
                fontSize: 14,
                color: AppColors.textMuted,
              ),
              indicatorColor: AppColors.tealPrimary,
              indicatorWeight: 2,
              indicatorSize: TabBarIndicatorSize.tab,
              dividerColor: AppColors.borderLight,
              tabs: const [
                Tab(text: 'Direct'),
                Tab(text: 'Needl'),
                Tab(text: 'Groups'),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _NeedlTab extends StatelessWidget {
  const _NeedlTab({
    required this.dmsFuture,
    required this.draftIdsFuture,
    required this.unreadByChannelFuture,
    required this.onReload,
  });

  final Future<List<ChannelModel>> dmsFuture;
  final Future<Set<String>> draftIdsFuture;
  final Future<Map<String, int>> unreadByChannelFuture;
  final VoidCallback onReload;

  @override
  Widget build(BuildContext context) {
    // Beta 12-14 (item 3): keep the last list on a failed refresh.
    return ResilientFutureBuilder<List<Object>>(
      keyPrefix: 'needls',
      errorMessage: 'Could not load Needls',
      onRetry: onReload,
      future: Future.wait([
        dmsFuture,
        draftIdsFuture,
        unreadByChannelFuture,
      ]),
      builder: (context, data, staleBar) {
        final allDms = data[0] as List<ChannelModel>;
        final draftIds = data[1] as Set<String>;
        final unreadByChannel = data[2] as Map<String, int>;
        final needls = PinnedChats.instance.sortPinnedFirst(
          allDms.where((dm) => dm.isGroupDm).toList(),
          (dm) => dm.id,
        );

        return RefreshIndicator(
          onRefresh: () async => onReload(),
          child: needls.isEmpty
              ? ListView(
                  padding: const EdgeInsets.all(AppGaps.screenH),
                  children: [
                    AppEmptyState(
                      icon: Icons.hub_outlined,
                      title: 'No Needls yet',
                      subtitle: 'A Needl is a private chat with two or more '
                          'colleagues that you created or joined — like a '
                          'group DM. Space channels stay under Groups.',
                      action: FilledButton.icon(
                        onPressed: () => context.push(AppRoutes.startDm),
                        icon: const Icon(Icons.person_add_alt_1_outlined,
                            size: 18),
                        label: const Text('Start a Needl'),
                      ),
                    ),
                  ],
                )
              : ListView.separated(
                  padding: const EdgeInsets.all(AppGaps.screenH),
                  itemCount: needls.length + (staleBar == null ? 0 : 1),
                  separatorBuilder: (_, __) =>
                      const SizedBox(height: AppGaps.itemGap),
                  itemBuilder: (context, rawIndex) {
                    if (staleBar != null && rawIndex == 0) return staleBar;
                    final index = rawIndex - (staleBar == null ? 0 : 1);
                    final needl = needls[index];
                    final preview = needl.lastMessage;
                    final hasDraft = draftIds.contains(needl.id);
                    final memberCount = needl.members.length;
                    final previewText = hasDraft
                        ? (preview != null
                            ? 'Draft · ${preview.previewLabel}'
                            : 'Draft awaiting')
                        : (preview != null
                            ? preview.previewLabel
                            : 'No messages yet');
                    final memberHint =
                        memberCount > 0 ? '$memberCount people' : 'Needl';

                    return ListenableBuilder(
                      listenable: TypingPresence.instance,
                      builder: (context, _) {
                        final typing =
                            TypingPresence.instance.labelFor(needl.id);
                        return DMRow(
                          key: ValueKey('needl-${needl.id}'),
                          pinned: PinnedChats.instance.isPinned(needl.id),
                          onLongPress: () => showPinChatSheet(context, id: needl.id, name: needl.displayName),
                          name: needl.displayName,
                          preview: '$memberHint · $previewText',
                          imageUrl: null,
                          elevated: true,
                          leading: needl.avatarUrl != null
                              ? GroupPhoto(url: needl.avatarUrl, size: 38, square: false)
                              : Container(
                                  width: 38,
                                  height: 38,
                                  decoration: BoxDecoration(
                                    color: AppColors.tealPrimary
                                        .withValues(alpha: 0.14),
                                    shape: BoxShape.circle,
                                  ),
                                  child: Icon(
                                    Icons.hub_outlined,
                                    size: 20,
                                    color: AppColors.tealDark,
                                  ),
                                ),
                          timestamp: hasDraft
                              ? null
                              : _formatTimestamp(preview?.sentAt),
                          unreadCount: unreadByChannel[needl.id] ?? 0,
                          isOnline: false,
                          typingLabel: typing,
                          onTap: () async {
                            await openDmChat(
                              context,
                              channelId: needl.id,
                              channel: needl,
                            );
                            onReload();
                          },
                        );
                      },
                    );
                  },
                ),
        );
      },
    );
  }
}

class _GroupsTab extends StatelessWidget {
  const _GroupsTab({
    required this.spacesFuture,
    required this.draftIdsFuture,
    required this.unreadByChannelFuture,
    required this.onReload,
  });

  final Future<List<SpaceModel>> spacesFuture;
  final Future<Set<String>> draftIdsFuture;
  final Future<Map<String, int>> unreadByChannelFuture;
  final VoidCallback onReload;

  int _spaceUnread(SpaceModel space, Map<String, int> unreadByChannel) {
    var total = 0;
    for (final channel in space.channels) {
      total += unreadByChannel[channel.id] ?? 0;
    }
    return total;
  }

  Future<void> _createGroup(BuildContext context) async {
    final created = await CreateSpaceDialog.show(context);
    if (created) onReload();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      // Bottom-left: bottom-right belongs to the Vocle assistant.
      floatingActionButtonLocation: FloatingActionButtonLocation.startFloat,
      floatingActionButton: AppFab(
        heroTag: 'messages-groups-new-group-fab',
        label: '+ New group',
        icon: Icons.group_add_outlined,
        onPressed: () => _createGroup(context),
      ),
      body: _buildBody(context),
    );
  }

  Widget _buildBody(BuildContext context) {
    // Beta 12-14 (item 3): one failed request no longer replaces the tab
    // with "Could not load groups" — last list + retry bar, auto-retry once.
    return ResilientFutureBuilder<List<Object>>(
      keyPrefix: 'groups',
      errorMessage: 'Could not load groups',
      onRetry: onReload,
      future: Future.wait([
        spacesFuture,
        draftIdsFuture,
        unreadByChannelFuture,
      ]),
      builder: (context, data, staleBar) {
        final spaces = PinnedChats.instance.sortPinnedFirst(
          data[0] as List<SpaceModel>,
          (s) => s.id,
        );
        final unreadByChannel = data[2] as Map<String, int>;

        if (spaces.isEmpty) {
          return _RefreshableEmpty(
            onRefresh: onReload,
            child: AppEmptyState(
              icon: Icons.domain_outlined,
              title: 'No channels yet',
              subtitle:
                  'Join a clinical group to see ward and team subgroups here.',
              action: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  FilledButton(
                    onPressed: () => context.push(AppRoutes.spacesList),
                    child: const Text('Browse / join groups'),
                  ),
                  const SizedBox(height: 8),
                  OutlinedButton(
                    onPressed: () => context.push(AppRoutes.startDm),
                    child: const Text('New message'),
                  ),
                ],
              ),
            ),
          );
        }

        return RefreshIndicator(
          onRefresh: () async => onReload(),
          child: ListView.separated(
            padding: const EdgeInsets.all(AppGaps.screenH),
            itemCount: spaces.length + (staleBar == null ? 0 : 1),
            separatorBuilder: (_, __) =>
                const SizedBox(height: AppGaps.itemGap),
            itemBuilder: (context, rawIndex) {
              if (staleBar != null && rawIndex == 0) return staleBar;
              final index = rawIndex - (staleBar == null ? 0 : 1);
              final space = spaces[index];
              final latest = _latestChannel(space);
              final preview = _groupPreview(latest);
              final timestamp = _formatTimestamp(latest?.lastMessage?.sentAt);

              return GroupRow(
                key: ValueKey('group-${space.id}'),
                name: space.name,
                imageUrl: space.avatarUrl,
                pinned: PinnedChats.instance.isPinned(space.id),
                onLongPress: () => showPinChatSheet(context, id: space.id, name: space.name),
                preview: preview,
                timestamp: timestamp,
                unreadCount: _spaceUnread(space, unreadByChannel),
                onTap: () async {
                  await Navigator.of(context, rootNavigator: true).push(
                    MaterialPageRoute<void>(
                      builder: (_) => SpaceSubgroupsPage(
                        space: space,
                        initialUnreadByChannel: unreadByChannel,
                      ),
                    ),
                  );
                  onReload();
                },
              );
            },
          ),
        );
      },
    );
  }

  ChannelModel? _latestChannel(SpaceModel space) {
    if (space.channels.isEmpty) return null;
    final sorted = List<ChannelModel>.of(space.channels)
      ..sort((a, b) {
        final at =
            a.lastMessage?.sentAt ?? DateTime.fromMillisecondsSinceEpoch(0);
        final bt =
            b.lastMessage?.sentAt ?? DateTime.fromMillisecondsSinceEpoch(0);
        return bt.compareTo(at);
      });
    return sorted.first;
  }

  String _groupPreview(ChannelModel? channel) {
    if (channel == null) return 'No subgroups yet';
    final tag = channel.displayName;
    final msg = channel.lastMessage;
    if (msg?.text == null || msg!.text!.isEmpty) {
      return tag;
    }
    final sender = (msg.senderName ?? '').trim();
    if (sender.isEmpty) return '$tag · ${msg.text}';
    return '$tag · $sender: ${msg.text}';
  }
}

/// Group → list of subgroups, with create (+) and live draft badges.
class SpaceSubgroupsPage extends StatefulWidget {
  const SpaceSubgroupsPage({
    required this.space,
    this.initialUnreadByChannel = const {},
    super.key,
  });

  final SpaceModel space;
  final Map<String, int> initialUnreadByChannel;

  @override
  State<SpaceSubgroupsPage> createState() => _SpaceSubgroupsPageState();
}

class _SpaceSubgroupsPageState extends State<SpaceSubgroupsPage> {
  late List<ChannelModel> _channels;
  Set<String> _draftIds = {};
  Map<String, int> _unreadByChannel = {};
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _channels = List.of(widget.space.channels);
    _unreadByChannel = Map.of(widget.initialUnreadByChannel);
    _refresh();
  }

  /// The channel list failed to load (and none were known): show an error
  /// with Retry, never "No subgroups yet" (beta 12-14 item 1 — a dropped
  /// request made a community with channels look empty).
  bool _loadFailed = false;
  bool _autoRetried = false;

  Future<void> _refresh() async {
    setState(() => _loading = true);
    final deps = AppDependencies.instance;
    // Independent: load together (was one after another).
    final draftsF = deps.draftMessageService
        .draftChannelIds()
        .catchError((_) => _draftIds);
    final unreadF = _loadUnreadByChannel();
    List<ChannelModel>? channels;
    try {
      channels = await deps.channelRepository.getSpaceChannels(widget.space.id);
    } catch (_) {
      channels = null;
    }
    final drafts = await draftsF;
    final unread = await unreadF;
    if (!mounted) return;
    setState(() {
      if (channels != null) _channels = channels;
      _loadFailed = channels == null;
      _draftIds = drafts;
      _unreadByChannel = unread;
      _loading = false;
    });
    if (channels == null && !_autoRetried) {
      _autoRetried = true;
      await Future<void>.delayed(const Duration(seconds: 2));
      if (mounted) await _refresh();
    } else if (channels != null) {
      _autoRetried = false;
    }
  }

  Future<Map<String, int>> _loadUnreadByChannel() async {
    try {
      final page = await AppDependencies.instance.notificationRepository
          .getRecentNotificationsShared();
      final counts = unreadCountsByChannel(page.notifications);
      // Chats with nothing unread lose their shade history (beta 12-13 item 1).
      unawaited(GroupedMessageNotification.pruneRead(
        {for (final e in counts.entries) if (e.value > 0) e.key},
      ));
      return counts;
    } catch (_) {
      return Map.of(_unreadByChannel);
    }
  }

  Future<void> _openChannel(ChannelModel channel) async {
    await AppDependencies.instance.recentItemsService.recordChannelVisit(
      spaceId: widget.space.id,
      channelId: channel.id,
      channelName: channel.name,
      spaceName: widget.space.name,
    );
    if (!mounted) return;
    await context.push(
      AppRoutes.channelPath(widget.space.id, channel.id),
      extra: channel,
    );
    await _refresh();
  }

  void _createSubgroup() {
    CreateChannelDialog.show(
      context,
      spaceId: widget.space.id,
      onCreated: (channel) {
        setState(() {
          _channels = [..._channels, channel];
        });
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final channels = List<ChannelModel>.of(_channels)
      ..sort((a, b) {
        final at =
            a.lastMessage?.sentAt ?? DateTime.fromMillisecondsSinceEpoch(0);
        final bt =
            b.lastMessage?.sentAt ?? DateTime.fromMillisecondsSinceEpoch(0);
        return bt.compareTo(at);
      });
    final sorted = PinnedChats.instance.sortPinnedFirst(channels, (c) => c.id);
    channels
      ..clear()
      ..addAll(sorted);

    final top = MediaQuery.paddingOf(context).top;

    return AnnotatedRegion<SystemUiOverlayStyle>(
      // Card-coloured header: icon colour follows the theme (REQ 6).
      value: (AppColors.isDark
              ? SystemUiOverlayStyle.light
              : SystemUiOverlayStyle.dark)
          .copyWith(statusBarColor: Colors.transparent),
      child: Scaffold(
        backgroundColor: AppColors.backgroundApp,
        body: Column(
          children: [
            Material(
              color: AppColors.surfaceCard,
              child: Padding(
                padding: EdgeInsets.fromLTRB(
                  4,
                  top + 4,
                  AppGaps.screenH,
                  10,
                ),
                child: Row(
                  children: [
                    IconButton(
                      tooltip: 'Back',
                      onPressed: () => Navigator.of(context).maybePop(),
                      icon: Icon(
                        Icons.arrow_back,
                        color: AppColors.textPrimary,
                      ),
                    ),
                    Expanded(
                      child: Text(
                        widget.space.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.screenTitle,
                      ),
                    ),
                    IconButton(
                      tooltip: 'Members',
                      onPressed: () => context.push(
                        AppRoutes.spaceMembersPath(widget.space.id),
                      ),
                      icon: Icon(
                        Icons.people_outline,
                        color: AppColors.textPrimary,
                      ),
                    ),
                    if (widget.space.inviteCode != null &&
                        widget.space.inviteCode!.isNotEmpty)
                      IconButton(
                        tooltip: 'Invite code',
                        onPressed: () => SpaceInviteShareSheet.show(
                          context,
                          spaceName: widget.space.name,
                          inviteCode: widget.space.inviteCode!,
                        ),
                        icon: Icon(
                          Icons.qr_code_2_rounded,
                          color: AppColors.textPrimary,
                        ),
                      ),
                    Material(
                      color: AppColors.tealPrimary,
                      borderRadius: AppRadius.button,
                      child: InkWell(
                        onTap: _createSubgroup,
                        borderRadius: AppRadius.button,
                        child: const SizedBox(
                          width: 36,
                          height: 36,
                          child: Icon(
                            Icons.add,
                            color: AppColors.textOnDark,
                            size: 22,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            Expanded(
              child: _loading && channels.isEmpty
                  ? const AppListSkeleton()
                  : channels.isEmpty && _loadFailed
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(AppGaps.screenH),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const ErrorBanner(
                              message: "Could not load this group's subgroups. Check your connection and try again.",
                            ),
                            const SizedBox(height: AppGaps.sectionGap),
                            FilledButton.icon(
                              key: const Key('subgroups-retry'),
                              onPressed: _refresh,
                              icon: const Icon(Icons.refresh, size: 18),
                              label: const Text('Retry'),
                            ),
                          ],
                        ),
                      ),
                    )
                  : channels.isEmpty
                      ? AppEmptyState(
                          icon: Icons.tag,
                          title: 'No subgroups yet',
                          subtitle: 'Create a subgroup for this clinical team.',
                          action: FilledButton.icon(
                            onPressed: _createSubgroup,
                            icon: const Icon(Icons.add),
                            label: const Text('New subgroup'),
                          ),
                        )
                      : RefreshIndicator(
                          onRefresh: _refresh,
                          child: ListView.separated(
                            padding: const EdgeInsets.all(AppGaps.screenH),
                            itemCount: channels.length,
                            separatorBuilder: (_, __) =>
                                const SizedBox(height: AppGaps.itemGap),
                            itemBuilder: (context, index) {
                              final channel = channels[index];
                              final preview = channel.lastMessage;
                              final hasDraft = _draftIds.contains(channel.id);
                              final previewText = hasDraft
                                  ? 'Draft awaiting'
                                  : _subgroupPreviewText(preview);

                              return SubgroupRow(
                                key: ValueKey('sub-${channel.id}'),
                                name: channel.displayName,
                                preview: previewText,
                                type: channel.type,
                                timestamp: hasDraft
                                    ? null
                                    : _formatTimestamp(preview?.sentAt),
                                unreadCount: _unreadByChannel[channel.id] ?? 0,
                                hasDraft: hasDraft,
                                onTap: () => _openChannel(channel),
                                pinned: PinnedChats.instance.isPinned(channel.id),
                                onLongPress: () async {
                                  await showPinChatSheet(context, id: channel.id, name: channel.displayName);
                                  if (mounted) setState(() {});
                                },
                              );
                            },
                          ),
                        ),
            ),
          ],
        ),
      ),
    );
  }

  String _subgroupPreviewText(LastMessagePreview? preview) {
    if (preview == null) return 'No new messages';
    final text = preview.text;
    if (text == null || text.isEmpty) return 'No new messages';
    final sender = (preview.senderName ?? '').trim();
    if (sender.isEmpty) return text;
    return '$sender: $text';
  }
}

class _DirectTab extends StatefulWidget {
  const _DirectTab({
    required this.dmsFuture,
    required this.pendingRequestsFuture,
    required this.draftIdsFuture,
    required this.unreadByChannelFuture,
    required this.onReload,
  });

  final Future<List<ChannelModel>> dmsFuture;
  final Future<List<MessageRequestModel>> pendingRequestsFuture;
  final Future<Set<String>> draftIdsFuture;
  final Future<Map<String, int>> unreadByChannelFuture;
  final VoidCallback onReload;

  @override
  State<_DirectTab> createState() => _DirectTabState();
}

class _DirectTabState extends State<_DirectTab> {
  String? _busyRequestId;

  /// Last list that loaded, shown (with a retry bar) when a refresh fails.
  List<Object>? _lastData;
  bool _autoRetried = false;
  Timer? _retryTimer;

  @override
  void dispose() {
    _retryTimer?.cancel();
    super.dispose();
  }

  Future<void> _acceptRequest(MessageRequestModel request) async {
    if (_busyRequestId != null) return;
    setState(() => _busyRequestId = request.id);
    try {
      final result = await AppDependencies.instance.messageRequestRepository
          .acceptRequest(request.id);
      final channel = result.channel ??
          await AppDependencies.instance.channelRepository
              .createOrGetDM(request.peer.id);
      if (!mounted) return;
      await openDmChat(
        context,
        channelId: channel.id,
        channel: channel,
      );
      widget.onReload();
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not accept request')),
      );
    } finally {
      if (mounted) setState(() => _busyRequestId = null);
    }
  }

  Future<void> _declineRequest(String id) async {
    if (_busyRequestId != null) return;
    setState(() => _busyRequestId = id);
    try {
      await AppDependencies.instance.messageRequestRepository
          .declineRequest(id);
      widget.onReload();
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not decline request')),
      );
    } finally {
      if (mounted) setState(() => _busyRequestId = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<List<Object>>(
      future: Future.wait([
        widget.dmsFuture,
        widget.pendingRequestsFuture,
        widget.draftIdsFuture,
        widget.unreadByChannelFuture,
      ]),
      builder: (context, snapshot) {
        // Beta 12-13 (item 3): a slow or dropped request used to replace the
        // whole tab with "Could not load direct messages." Now the last good
        // list stays on screen with a small retry bar, the first failure is
        // retried once automatically, and an empty failure offers Retry.
        if (snapshot.hasData) {
          _lastData = snapshot.data;
          _autoRetried = false;
        }
        final failed = snapshot.hasError && snapshot.connectionState == ConnectionState.done;
        if (failed && !_autoRetried) {
          _autoRetried = true;
          _retryTimer?.cancel();
          _retryTimer = Timer(const Duration(seconds: 3), () {
            if (mounted) widget.onReload();
          });
        }
        final data = snapshot.hasData ? snapshot.data : _lastData;

        // Keep showing the previous list while a background refresh runs;
        // only the very first load shows the skeleton.
        if (data == null && !failed) {
          return const AppListSkeleton();
        }
        if (data == null) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(AppGaps.screenH),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const ErrorBanner(
                    message: 'Could not load your chats. Check your connection and try again.',
                  ),
                  const SizedBox(height: AppGaps.sectionGap),
                  FilledButton.icon(
                    key: const Key('dm-retry'),
                    onPressed: widget.onReload,
                    icon: const Icon(Icons.refresh, size: 18),
                    label: const Text('Retry'),
                  ),
                  const SizedBox(height: 8),
                  TextButton(
                    onPressed: () => context.push(AppRoutes.startDm),
                    child: const Text('New message'),
                  ),
                ],
              ),
            ),
          );
        }

        final allDms = data[0] as List<ChannelModel>;
        final pending = data[1] as List<MessageRequestModel>;
        final draftIds = data[2] as Set<String>;
        final unreadByChannel = data[3] as Map<String, int>;
        final staleBar = failed
            ? Material(
                key: const Key('dm-stale-bar'),
                color: AppColors.statusWarnTint,
                borderRadius: BorderRadius.circular(10),
                child: ListTile(
                  dense: true,
                  leading: Icon(Icons.cloud_off_outlined, color: AppColors.statusWarning, size: 20),
                  title: Text("Couldn't refresh — showing your last list", style: AppTextStyles.caption),
                  trailing: TextButton(onPressed: widget.onReload, child: const Text('Retry')),
                ),
              )
            : null;
        // Needls (3+ people) live under the Needl tab — keep Direct 1:1 / notes.
        // Pinned chats first (beta 12-13, item 15).
        final dms = PinnedChats.instance.sortPinnedFirst(
          allDms.where((dm) => !dm.isGroupDm).toList(),
          (dm) => dm.id,
        );

        if (dms.isEmpty && pending.isEmpty) {
          return _RefreshableEmpty(
            onRefresh: widget.onReload,
            child: AppEmptyState(
              icon: Icons.chat_bubble_outline,
              title: 'No direct messages yet',
              subtitle:
                  'Search by name or mobile number to start a private chat. '
                  'Doctors outside your network must approve a request first — '
                  'no chat or Seen until they accept.',
              action: FilledButton.icon(
                onPressed: () => context.push(AppRoutes.startDm),
                icon: const Icon(Icons.edit_outlined, size: 18),
                label: const Text('New message'),
              ),
            ),
          );
        }

        return BlocBuilder<PresenceCubit, Map<String, PresenceInfo>>(
          builder: (context, presence) {
            return RefreshIndicator(
              onRefresh: () async => widget.onReload(),
              child: ListView(
                padding: const EdgeInsets.all(AppGaps.screenH),
                children: [
                  if (staleBar != null) ...[staleBar, const SizedBox(height: AppGaps.itemGap)],
                  if (pending.isNotEmpty) ...[
                    Text(
                      'Message requests',
                      style: AppTextStyles.cardTitle.copyWith(
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    Text(
                      'No chat or Seen until you accept',
                      style: AppTextStyles.caption.copyWith(
                        color: AppColors.textMuted,
                      ),
                    ),
                    const SizedBox(height: AppGaps.itemGap),
                    ...pending.map((request) {
                      final busy = _busyRequestId == request.id;
                      final peerLine = [
                        request.peer.role.label,
                        if (request.peer.speciality?.isNotEmpty == true)
                          request.peer.speciality!,
                        if (request.peer.institution?.isNotEmpty == true)
                          request.peer.institution!,
                      ].join(' · ');
                      return Padding(
                        padding: const EdgeInsets.only(bottom: AppGaps.itemGap),
                        child: Material(
                          color: AppColors.surfaceCard,
                          borderRadius: AppRadius.card,
                          child: Padding(
                            padding: const EdgeInsets.all(12),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Row(
                                  children: [
                                    AppAvatar(
                                      name: request.peer.displayName,
                                      imageUrl: request.peer.avatarUrl,
                                    ),
                                    const SizedBox(width: 10),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            request.peer.displayName,
                                            style: AppTextStyles.cardTitle,
                                          ),
                                          if (peerLine.isNotEmpty)
                                            Text(
                                              peerLine,
                                              style: AppTextStyles.caption
                                                  .copyWith(
                                                color: AppColors.textMuted,
                                              ),
                                            ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                                if (request.introMessage.isNotEmpty)
                                  Padding(
                                    padding: const EdgeInsets.only(top: 8),
                                    child: Text(
                                      '"${request.introMessage}"',
                                      style: AppTextStyles.cardTitle.copyWith(
                                        fontWeight: FontWeight.w400,
                                        fontSize: 13,
                                        fontStyle: FontStyle.italic,
                                        color: AppColors.textMuted,
                                      ),
                                    ),
                                  ),
                                const SizedBox(height: 10),
                                Row(
                                  children: [
                                    Expanded(
                                      child: OutlinedButton(
                                        onPressed: busy
                                            ? null
                                            : () => _declineRequest(request.id),
                                        child: const Text('Decline'),
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    Expanded(
                                      child: FilledButton(
                                        onPressed: busy
                                            ? null
                                            : () => _acceptRequest(request),
                                        child: busy
                                            ? const SizedBox(
                                                width: 18,
                                                height: 18,
                                                child:
                                                    CircularProgressIndicator(
                                                  strokeWidth: 2,
                                                ),
                                              )
                                            : const Text('Accept & chat'),
                                      ),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ),
                      );
                    }),
                    if (dms.isNotEmpty) ...[
                      const SizedBox(height: AppGaps.sectionGap),
                      Text(
                        'Recent chats',
                        style: AppTextStyles.cardTitle.copyWith(
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: AppGaps.itemGap),
                    ],
                  ],
                  ...dms.map((dm) {
                    final preview = dm.lastMessage;
                    final hasDraft = draftIds.contains(dm.id);
                    final peer = dm.peer;
                    final isOnline =
                        peer != null && (presence[peer.id]?.isOnline ?? false);
                    final previewText = hasDraft
                        ? (preview != null
                            ? 'Draft · ${preview.previewLabel}'
                            : 'Draft awaiting')
                        : (preview != null
                            ? preview.previewLabel
                            : 'No messages yet');

                    return Padding(
                      padding: const EdgeInsets.only(bottom: AppGaps.itemGap),
                      child: ListenableBuilder(
                        listenable: TypingPresence.instance,
                        builder: (context, _) {
                          final typing =
                              TypingPresence.instance.labelFor(dm.id);
                          return DMRow(
                            key: ValueKey('dm-${dm.id}'),
                            pinned: PinnedChats.instance.isPinned(dm.id),
                            onLongPress: () => showPinChatSheet(context, id: dm.id, name: dm.displayName),
                            name: dm.displayName,
                            preview: previewText,
                            imageUrl: peer?.avatarUrl,
                            timestamp: hasDraft
                                ? null
                                : _formatTimestamp(preview?.sentAt),
                            unreadCount: unreadByChannel[dm.id] ?? 0,
                            isOnline: isOnline,
                            typingLabel: typing,
                            onTap: () async {
                              await openDmChat(
                                context,
                                channelId: dm.id,
                                channel: dm,
                              );
                              widget.onReload();
                            },
                          );
                        },
                      ),
                    );
                  }),
                ],
              ),
            );
          },
        );
      },
    );
  }
}

String? _formatTimestamp(DateTime? sentAt) {
  if (sentAt == null) return null;
  final local = sentAt.toLocal();
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final day = DateTime(local.year, local.month, local.day);
  if (day == today) return DateFormat.jm().format(local);
  if (day == today.subtract(const Duration(days: 1))) return 'Yesterday';
  if (now.difference(local).inDays < 7) return DateFormat.E().format(local);
  return DateFormat.MMMd().format(local);
}

/// Empty state that can still be pulled to refresh. A bare
/// [AppEmptyState] is not scrollable, so a [RefreshIndicator] around it
/// never fires (sanity F1: pull-to-refresh did nothing on empty tabs).
class _RefreshableEmpty extends StatelessWidget {
  const _RefreshableEmpty({required this.onRefresh, required this.child});

  final VoidCallback onRefresh;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) => RefreshIndicator(
        onRefresh: () async => onRefresh(),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          children: [
            ConstrainedBox(
              constraints: BoxConstraints(minHeight: constraints.maxHeight),
              child: Center(child: child),
            ),
          ],
        ),
      ),
    );
  }
}
