import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:medcollab_app/core/di/app_dependencies.dart';
import 'package:medcollab_app/core/theme/app_colors.dart';
import 'package:medcollab_app/features/profile/presentation/pages/avatar_crop_page.dart';

/// Picture of a Needl or community (beta 12-13, items 12 + 14): its own
/// photo when one was set, otherwise the default group icon — never a
/// member's photo.
class GroupPhoto extends StatelessWidget {
  const GroupPhoto({
    this.url,
    this.size = 40,
    this.icon = Icons.groups_outlined,
    this.square = true,
    super.key,
  });

  final String? url;
  final double size;
  final IconData icon;
  final bool square;

  @override
  Widget build(BuildContext context) {
    final radius = square ? BorderRadius.circular(size * 0.28) : BorderRadius.circular(size);
    final fallback = Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: AppColors.navyPrimary, borderRadius: radius),
      child: Icon(icon, color: AppColors.tealPrimary, size: size * 0.5),
    );
    final u = url;
    if (u == null || u.isEmpty) return fallback;
    return ClipRRect(
      borderRadius: radius,
      child: CachedNetworkImage(
        imageUrl: u,
        width: size,
        height: size,
        fit: BoxFit.cover,
        placeholder: (_, __) => fallback,
        errorWidget: (_, __, ___) => fallback,
      ),
    );
  }
}

/// Lets the doctor take, choose, or remove a group photo. Returns:
/// - the uploaded URL when a new photo was chosen,
/// - '' when "Remove photo" was picked,
/// - null when cancelled.
Future<String?> pickGroupPhoto(BuildContext context, {required bool hasPhoto}) async {
  final choice = await showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          ListTile(
            key: const Key('group-photo-gallery'),
            leading: const Icon(Icons.photo_library_outlined),
            title: const Text('Choose from gallery'),
            onTap: () => Navigator.pop(ctx, 'gallery'),
          ),
          ListTile(
            key: const Key('group-photo-camera'),
            leading: const Icon(Icons.photo_camera_outlined),
            title: const Text('Take photo'),
            onTap: () => Navigator.pop(ctx, 'camera'),
          ),
          if (hasPhoto)
            ListTile(
              key: const Key('group-photo-remove'),
              leading: Icon(Icons.delete_outline, color: AppColors.statusError),
              title: Text('Remove photo', style: TextStyle(color: AppColors.statusError)),
              onTap: () => Navigator.pop(ctx, 'remove'),
            ),
        ],
      ),
    ),
  );
  if (choice == null || !context.mounted) return null;
  if (choice == 'remove') return '';
  final bytes = await AvatarCropPage.pickAndCrop(
    context,
    source: choice == 'camera' ? ImageSource.camera : ImageSource.gallery,
  );
  if (bytes == null || !context.mounted) return null;
  ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Uploading photo…')));
  final upload = await AppDependencies.instance.mediaRepository.uploadFile(
    bytes: bytes,
    fileName: 'group.jpg',
    mimeType: 'image/jpeg',
    context: 'avatar',
  );
  return upload.url.isEmpty ? null : upload.url;
}
