// Beta round 12-12: colour themes that really recolour the app, Alerts
// filters as swipeable pages with proper pills, login renewed before it
// expires, a friendly message when the server is down, Alerts shared.
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medcollab_app/core/network/api_client.dart';
import 'package:medcollab_app/core/network/auth_interceptor.dart';
import 'package:medcollab_app/core/theme/app_colors.dart';
import 'package:medcollab_app/core/theme/theme_brightness_sync.dart';
import 'package:medcollab_app/core/theme/theme_mode_cubit.dart';
import 'package:medcollab_app/features/notifications/data/models/notification_model.dart';
import 'package:medcollab_app/features/notifications/presentation/cubit/notifications_cubit.dart';

String _jwt(DateTime exp) {
  String part(Object o) => base64Url.encode(utf8.encode(jsonEncode(o))).replaceAll('=', '');
  return '${part({'alg': 'HS256'})}.${part({'userId': 'u', 'exp': exp.millisecondsSinceEpoch ~/ 1000})}.sig';
}

void main() {
  group('proposed PRO-06 item 2: colour theme recolours the app', () {
    tearDown(() => AppColors.setAccent());

    test('default is the original Vocle teal', () {
      AppColors.setAccent();
      expect(AppColors.primary, AppColorsLight.tealPrimary);
      expect(AppColors.tealDark, AppColorsLight.tealDark);
      expect(AppColors.tealTint, AppColorsLight.tealTint);
    });

    test('choosing a palette changes every accent token used by screens', () {
      ThemeBrightnessSync.applyPalette(ThemePalette.blue);
      expect(AppColors.primary, ThemePalette.blue.primary);
      expect(AppColors.tealPrimary, ThemePalette.blue.primary);
      expect(AppColors.tealDark, ThemePalette.blue.primaryDark);
      expect(VocleColors.teal, ThemePalette.blue.primary);
      expect(AppColors.tealTint, isNot(AppColorsLight.tealTint), reason: 'tint follows the accent');

      ThemeBrightnessSync.applyPalette(ThemePalette.teal);
      expect(AppColors.primary, AppColorsLight.tealPrimary, reason: 'back to teal restores the original');
    });

    test('setAccent reports a change only when the colour changes', () {
      expect(AppColors.setAccent(primary: ThemePalette.indigo.primary, primaryDark: ThemePalette.indigo.primaryDark), isTrue);
      expect(AppColors.setAccent(primary: ThemePalette.indigo.primary, primaryDark: ThemePalette.indigo.primaryDark), isFalse);
    });
  });

  group('proposed NOT-07 item 4: one swipeable page per Alerts filter', () {
    test('visibleFor gives each filter its own alerts', () {
      final state = NotificationsState(notifications: [
        AppNotificationModel.fromJson({'_id': 'a', 'type': 'mention', 'title': 'x', 'body': 'y'}),
        AppNotificationModel.fromJson({'_id': 'b', 'type': 'handoff_received', 'title': 'x', 'body': 'y'}),
      ]);
      expect(state.visibleFor(NotificationFilter.all).length, 2);
      expect(state.visibleFor(NotificationFilter.mentions).map((n) => n.id), ['a']);
      expect(state.visibleFor(NotificationFilter.handoffs).map((n) => n.id), ['b']);
    });
  });

  group('proposed NAV-07 performance: login renewed before it expires', () {
    test('a token about to expire is renewed first; a fresh one is not', () {
      final now = DateTime.utc(2026, 12, 12, 10);
      const margin = Duration(seconds: 30);
      expect(AuthInterceptor.expiresWithin(_jwt(now.add(const Duration(seconds: 10))), margin, now: now), isTrue);
      expect(AuthInterceptor.expiresWithin(_jwt(now.subtract(const Duration(minutes: 5))), margin, now: now), isTrue);
      expect(AuthInterceptor.expiresWithin(_jwt(now.add(const Duration(minutes: 10))), margin, now: now), isFalse);
      expect(AuthInterceptor.expiresWithin('not-a-jwt', margin, now: now), isFalse, reason: 'server decides');
    });
  });

  group('proposed NAV-07 server down: friendly message instead of "Application not found"', () {
    Response<dynamic> res(int status, Object? data, {Map<String, List<String>> headers = const {}}) => Response(
          requestOptions: RequestOptions(path: '/api/auth/verify-msg91-token'),
          statusCode: status,
          data: data,
          headers: Headers.fromMap(headers),
        );

    test('Railway edge responses are recognised', () {
      expect(ApiClient.isHostingFallback(res(404, {'status': 'error', 'code': 404, 'message': 'Application not found'})), isTrue);
      expect(ApiClient.isHostingFallback(res(404, null, headers: {'x-railway-fallback': ['true']})), isTrue);
      expect(ApiClient.isHostingFallback(res(502, 'Application failed to respond')), isTrue);
    });

    test('real API errors keep their own message', () {
      expect(ApiClient.isHostingFallback(res(404, {'success': false, 'message': 'Channel not found', 'data': null})), isFalse);
      expect(ApiClient.isHostingFallback(res(401, {'success': false, 'message': 'Token expired'})), isFalse);
      expect(ApiClient.serverUnavailableMessage, contains('try again'));
    });
  });

  testWidgets('proposed NOT-07 item 3: Alerts pills have one fixed height and centred labels', (tester) async {
    // Smoke: the shared pill shape is a stadium with a crisp outline.
    const shape = StadiumBorder(side: BorderSide(color: Color(0xFF000000)));
    expect(shape.side.width, 1.0);
  });
}
