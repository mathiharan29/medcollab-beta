import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:medcollab_app/app.dart';
import 'package:medcollab_app/core/config/app_version.dart';
import 'package:medcollab_app/core/di/app_dependencies.dart';
import 'package:medcollab_app/core/diagnostics/crash_reporter.dart';
import 'package:medcollab_app/features/calls/call_controller.dart';
import 'package:medcollab_app/features/calls/call_page.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Initial chrome until the first frame: the bottom tab bar is navy in both
  // themes, so the system navigation bar matches it with light icons
  // (REQ 6). ThemeBrightnessSync keeps it in step afterwards.
  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      statusBarIconBrightness: Brightness.dark,
      systemNavigationBarColor: Color(0xFF0D1B3E),
      systemNavigationBarIconBrightness: Brightness.light,
    ),
  );

  // Beta 12-14 (item 4): report uncaught errors (was: none — crashes on
  // doctors' phones could not be diagnosed).
  final crashes = CrashReporter.instance..install();

  AppDependencies.instance.init();
  // F9: real installed version for Profile / Developer screens (not awaited).
  unawaited(AppVersion.load());

  final deps = AppDependencies.instance;
  crashes
    ..appVersion = (() => AppVersion.label)
    ..currentScreen = (() => deps.appRouter.router.routeInformationProvider.value.uri.path)
    ..send = (report) async {
      await deps.apiClient.post<void>('/api/support/crash', data: report);
    }
    ..flush();

  // Voice / video calls (beta 12-14, item 7).
  CallController.pageBuilder = () => const CallPage();
  CallController.instance.attach(
    socket: deps.socketClient,
    api: deps.apiClient,
    navigator: deps.appRouter.rootNavigatorKey,
    myUserId: () => deps.authBloc.state.user?.id ?? '',
  );

  // Draw the first frame immediately (REQ 13). Push setup (Firebase init,
  // background-message engine, channels, launch notification) used to be
  // awaited here and kept the app blank for several seconds. It now starts
  // once the doctor is signed in (FcmService.registerTokenWithBackend), so
  // the phone/OTP screens are never interrupted by the permission dialog.
  // Notification taps that arrive first are buffered and replayed.
  runApp(const MedCollabApp());
}
