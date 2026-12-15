import 'package:firebase_messaging_platform_interface/firebase_messaging_platform_interface.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medcollab_app/core/notifications/call_notification.dart';
import 'package:medcollab_app/core/notifications/grouped_message_notification.dart';
import 'package:medcollab_app/features/calls/call_controller.dart';
import 'package:medcollab_app/features/calls/call_page.dart';

import 'support/device_harness.dart';

Future<void> expectNativeCallNotifications(String callId, int count) async {
  final deadline = Stopwatch()..start();
  while (true) {
    final notifications =
        await GroupedMessageNotification.plugin.getActiveNotifications();
    final calls = notifications.where((entry) => entry.tag == 'call').toList();
    if (calls.length == count ||
        deadline.elapsed >= const Duration(seconds: 6)) {
      expect(calls, hasLength(count));
      if (count == 1) {
        expect(calls.single.id, CallNotification.idFor(callId));
        expect(calls.single.body, 'Incoming voice call');
      }
      return;
    }
    await Future<void>.delayed(const Duration(milliseconds: 150));
  }
}

void main() {
  deviceMain();
  if (devicePhase != 'call-notification-pilot') {
    throw DeviceInfrastructureError('Unknown call notification pilot phase');
  }

  deviceCase('PILOT-CALL-NOTIFICATION', (tester) async {
    await initializeDevice();
    await deviceStorage.clearAll();
    await control('notification-permission', {'granted': true});
    deviceMessaging.granted = true;
    final controller = CallController.instance;
    await launch(tester, session: 'A', firebase: true, currentChat: true,
        configureApp: () {
      // The device harness constructs MedCollabApp directly. Attach calls as
      // main.dart does before the app connects its authenticated socket.
      CallController.pageBuilder = () => const CallPage();
      controller.attach(
        socket: deps.socketClient,
        api: deps.apiClient,
        navigator: deps.appRouter.rootNavigatorKey,
        myUserId: () => deps.authBloc.state.user?.id ?? '',
      );
    });
    await until(tester, () => deps.socketClient.isConnected,
        'callee connects to the disposable signaling server');
    await openChat(tester, chatId(await fixture()));
    await GroupedMessageNotification.plugin.cancelAll();
    final call = await control('pilot-call-invite');
    final callId = call['callId'] as String;
    await until(
        tester,
        () =>
            controller.session?.callId == callId &&
            controller.session?.phase == CallPhase.ringingIn,
        'foreground socket invitation rings for the exact call');
    final callPage = find.byType(CallPage, skipOffstage: false);
    await until(tester, () => callPage.evaluate().isNotEmpty,
        'foreground call page is rendered');
    expect(callPage, findsOneWidget);
    await expectNativeCallNotifications(callId, 0);

    final onPush = CallNotification.onPush;
    expect(onPush, isNotNull);
    var duplicateDelivered = false;
    CallNotification.onPush = (data) {
      if (data['callId'] == callId) duplicateDelivered = true;
      onPush!(data);
    };
    try {
      FirebaseMessagingPlatform.onMessage.add(RemoteMessage(data: {
        'type': CallNotification.type,
        'callId': callId,
        'channelId': call['channelId'],
        'kind': 'audio',
        'callerName': 'Dr Synthetic Device B',
        'expiresAt': call['expiresAt'].toString(),
      }));
      await until(tester, () => duplicateDelivered,
          'the injected duplicate reaches the call controller');
    } finally {
      CallNotification.onPush = onPush;
    }
    expect(callPage, findsOneWidget);
    expect(controller.session?.callId, callId);
    await expectNativeCallNotifications(callId, 0);
    observations.add('Socket and injected push shared one foreground route '
        'with no active native Calls notification.');

    await control('pilot-call-background');
    await expectNativeCallNotifications(callId, 1);
    observations.add('Taking the app offscreen showed one matching native '
        'Calls notification.');

    await control('pilot-call-cancel');
    await control('pilot-call-resume');
    await until(tester, () => !controller.inCall,
        'the cancelled call ends after resume');
    await expectNativeCallNotifications(callId, 0);
    observations.add('The peer cancelled the exact call on the backend and '
        'the native notification cleared.');

    await until(
        tester,
        () => controller.session == null && callPage.evaluate().isEmpty,
        'the ended call route clears before redial');
    final second = await control('pilot-call-invite');
    final declinedId = second['callId'] as String;
    expect(declinedId, isNot(callId));
    await until(
        tester,
        () =>
            controller.session?.callId == declinedId &&
            controller.session?.phase == CallPhase.ringingIn &&
            callPage.evaluate().length == 1,
        'the second call rings in its own foreground route');
    await control('pilot-call-background');
    await expectNativeCallNotifications(declinedId, 1);
    final decline = await control('pilot-call-decline-from-shade');
    expect(decline['callId'], declinedId);
    await expectNativeCallNotifications(declinedId, 0);
    await control('pilot-call-resume');
    await until(tester, () => !controller.inCall,
        'the decline from Android System UI ends the app call');
    observations.add('The native Decline button sent one REST request for '
        'the second call, changed its backend state, and cleared its shade entry.');
    await cleanupDevice(tester);
  });
}
