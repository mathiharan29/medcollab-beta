import 'package:flutter/material.dart';
import 'package:medcollab_app/core/theme/app_colors.dart';
import 'package:medcollab_app/core/theme/app_radius.dart';
import 'package:medcollab_app/core/theme/app_text_styles.dart';
import 'package:medcollab_app/shared/presentation/widgets/group_photo.dart';

/// Group list row for Messages → Groups (brief SCREEN 2).
class GroupRow extends StatelessWidget {
  const GroupRow({
    required this.name,
    required this.preview,
    this.timestamp,
    this.unreadCount = 0,
    this.onTap,
    this.imageUrl,
    this.pinned = false,
    this.onLongPress,
    super.key,
  });

  /// Pinned to the top of the list (beta 12-13).
  final bool pinned;
  final VoidCallback? onLongPress;

  /// Community photo (beta 12-13); null = default group icon.
  final String? imageUrl;
  final String name;
  final String preview;
  final String? timestamp;
  final int unreadCount;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        onLongPress: onLongPress,
        borderRadius: const BorderRadius.all(Radius.circular(10)),
        child: Container(
          decoration: BoxDecoration(
            color: AppColors.surfaceCard,
            borderRadius: const BorderRadius.all(Radius.circular(10)),
            border: Border.all(
              color: AppColors.borderDefault,
              width: 0.5,
            ),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          child: Row(
            children: [
              GroupPhoto(url: imageUrl),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.cardTitle,
                    ),
                    const SizedBox(height: 2),
                    Text(
                      preview,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.caption,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  if (timestamp != null && timestamp!.isNotEmpty || pinned)
                    Row(mainAxisSize: MainAxisSize.min, children: [
                      if (pinned) Icon(Icons.push_pin, size: 13, color: AppColors.textMuted, semanticLabel: 'Pinned'),
                      if (pinned && timestamp != null && timestamp!.isNotEmpty) const SizedBox(width: 4),
                      if (timestamp != null && timestamp!.isNotEmpty) Text(timestamp!, style: AppTextStyles.timestamp),
                    ]),
                  if (unreadCount > 0) ...[
                    const SizedBox(height: 4),
                    Container(
                      constraints: const BoxConstraints(minWidth: 18),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 6,
                        vertical: 2,
                      ),
                      decoration: BoxDecoration(
                        color: AppColors.tealPrimary,
                        borderRadius: AppRadius.pill,
                      ),
                      child: Text(
                        unreadCount > 99 ? '99+' : '$unreadCount',
                        textAlign: TextAlign.center,
                        style: AppTextStyles.badge.copyWith(
                          color: AppColors.textOnDark,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
