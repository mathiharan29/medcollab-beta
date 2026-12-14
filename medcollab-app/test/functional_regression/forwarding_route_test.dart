import 'dart:convert';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:medcollab_app/core/router/app_router.dart';
import 'package:medcollab_app/core/router/app_routes.dart';
import 'package:medcollab_app/core/storage/secure_storage_service.dart';
import 'package:medcollab_app/features/auth/data/repositories/auth_repository.dart';
import 'package:medcollab_app/features/auth/data/repositories/user_repository.dart';
import 'package:medcollab_app/features/auth/presentation/bloc/auth_bloc.dart';
import 'package:medcollab_app/features/auth/presentation/bloc/auth_event.dart';
import 'package:medcollab_app/features/auth/presentation/bloc/auth_state.dart';
import 'package:medcollab_app/features/messages/presentation/pages/channel_chat_page.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medcollab_app/core/di/app_dependencies.dart';
import 'package:medcollab_app/features/auth/data/models/user_model.dart';
import 'package:medcollab_app/features/messages/data/models/message_model.dart';
import 'package:medcollab_app/features/messages/presentation/widgets/forward_message_sheet.dart';
import 'fakes/chat_fakes.dart';

void main() {
  testWidgets('FR-LINK-02: copy exact message link and resolve route',
      (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({});
    final deps = AppDependencies.instance;
    deps.init();
    final previousAdapter = deps.apiClient.dio.httpClientAdapter;
    final adapter = _LinkAdapter();
    deps.apiClient.dio.httpClientAdapter = adapter;
    addTearDown(() => deps.apiClient.dio.httpClientAdapter = previousAdapter);

    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          copied = (call.arguments as Map)['text'] as String?;
        }
        return null;
      },
    );
    addTearDown(() => tester.binding.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, null));
    const source = MessageModel(
      id: 'source-message', channelId: 'source-channel',
      sender: UserModel(id: 'doctor-a', name: 'Doctor A'),
      content: MessageContent(text: 'Synthetic shift note'),
    );
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Builder(
      builder: (context) => TextButton(
        onPressed: () => showForwardMessageSheet(context,
            message: source, sourceChannelId: source.channelId),
        child: const Text('Open source message'),
      ),
    ))));
    await tester.tap(find.text('Open source message'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Copy message link'));
    await tester.pumpAndSettle();
    expect(copied, 'vocle://c/source-channel/m/source-message');
    expect(find.text('Forward message'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());

    final socket = FakeSocketClient();
    final auth = _LinkAuthBloc(socket);
    final router = AppRouter(authBloc: auth).router;
    addTearDown(() async {
      router.dispose();
      await auth.close();
      await socket.disposeFake();
    });
    auth.setStatus(AuthStatus.unauthenticated);
    await tester.pumpWidget(BlocProvider<AuthBloc>.value(
      value: auth,
      child: MaterialApp.router(routerConfig: router),
    ));
    router.go(copied!);
    await tester.pumpAndSettle();
    expect(router.routeInformationProvider.value.uri.path, AppRoutes.phoneEntry);
    expect(find.byType(ChannelChatPage), findsNothing);
    expect(adapter.paths, isNot(contains('/api/channels/source-channel')));

    auth.setStatus(AuthStatus.authenticated);
    await tester.pumpAndSettle();
    final chat = tester.widget<ChannelChatPage>(find.byType(ChannelChatPage));
    expect(chat.channelId, 'source-channel');
    expect(chat.initialMessageId, 'source-message');
    expect(router.routeInformationProvider.value.uri.path,
        '/links/c/source-channel/m/source-message');
    expect(adapter.paths, contains('/api/channels/source-channel'));

    router.go(copied!);
    await tester.pumpAndSettle();
    expect(tester.widget<ChannelChatPage>(find.byType(ChannelChatPage))
        .initialMessageId, 'source-message');
    await tester.pumpWidget(const SizedBox.shrink());
  });
}

class _LinkAuthBloc extends AuthBloc {
  _LinkAuthBloc(FakeSocketClient socket)
      : super(
          authRepository: AuthRepository(
            apiClient: isolatedApiClient(),
            storage: SecureStorageService(),
            socketClient: socket,
          ),
          userRepository: UserRepository(apiClient: isolatedApiClient()),
        );

  void setStatus(AuthStatus status) => emit(AuthState(
        status: status,
        user: status == AuthStatus.authenticated
            ? const UserModel(id: 'doctor-a', name: 'Doctor A')
            : null,
      ));
}

class _LinkAdapter implements HttpClientAdapter {
  final paths = <String>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options,
      Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    paths.add(options.path);
    return ResponseBody.fromString(
      jsonEncode({
        'success': true,
        'data': {
          'channel': {'_id': 'source-channel', 'name': 'Synthetic DM', 'type': 'direct'},
          'channels': [], 'messages': [], 'members': [], 'notifications': [],
          'unreadCount': 0, 'count': 0,
        },
      }),
      200,
      headers: {'content-type': ['application/json']},
    );
  }

  @override
  void close({bool force = false}) {}
}
