import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart' show visibleForTesting;
import 'package:medcollab_app/core/storage/secure_storage_service.dart';

typedef SessionExpiredCallback = void Function();
typedef AccessTokenRefreshedCallback = Future<void> Function(String accessToken);
typedef TokenRefreshCallback = Future<String?> Function();

/// Attaches JWT to requests and silently refreshes on 401.
class AuthInterceptor extends Interceptor {
  AuthInterceptor({
    required SecureStorageService storage,
    required Dio dio,
    required Future<String?> Function() refreshToken,
    this.onSessionExpired,
    this.onAccessTokenRefreshed,
  })  : _storage = storage,
        _dio = dio,
        _refreshToken = refreshToken;

  final SecureStorageService _storage;
  final Dio _dio;
  final Future<String?> Function() _refreshToken;
  final SessionExpiredCallback? onSessionExpired;
  final AccessTokenRefreshedCallback? onAccessTokenRefreshed;

  static const _skipAuthKey = 'skipAuth';
  static const _skipRefreshKey = 'skipRefresh';

  @override
  Future<void> onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    final skipAuth = options.extra[_skipAuthKey] == true;
    if (!skipAuth) {
      try {
        var token = await _storage.getAccessToken();
        // Renew a login that has expired (or is about to) BEFORE sending:
        // otherwise every call after 15 idle minutes costs a rejected request,
        // a refresh and a resend — three trips across the network instead of
        // two, for every screen loading at once (beta 12-12, performance).
        if (token != null && token.isNotEmpty && expiresWithin(token, _renewMargin)) {
          final refresh = await _storage.getRefreshToken();
          if (refresh != null && refresh.isNotEmpty) {
            final renewed = await _refreshToken();
            if (renewed != null && renewed.isNotEmpty) token = renewed;
          }
        }
        if (token != null && token.isNotEmpty) {
          options.headers['Authorization'] = 'Bearer $token';
        }
      } catch (_) {
        // Corrupt/missing storage — proceed without token; API returns 401.
      }
    }
    handler.next(options);
  }

  static const _renewMargin = Duration(seconds: 30);

  /// True when the JWT's `exp` is within [margin] of now (or already past).
  /// An unreadable token returns false: the server decides, and a 401 still
  /// goes through the normal refresh below.
  @visibleForTesting
  static bool expiresWithin(String jwt, Duration margin, {DateTime? now}) {
    try {
      final parts = jwt.split('.');
      if (parts.length != 3) return false;
      final payload = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(parts[1]))));
      final exp = (payload is Map ? payload['exp'] : null);
      if (exp is! num) return false;
      final expiry = DateTime.fromMillisecondsSinceEpoch(exp.toInt() * 1000, isUtc: true);
      return expiry.difference((now ?? DateTime.now()).toUtc()) <= margin;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<void> onError(
    DioException err,
    ErrorInterceptorHandler handler,
  ) async {
    final skipRefresh = err.requestOptions.extra[_skipRefreshKey] == true;
    final isUnauthorized = err.response?.statusCode == 401;

    if (!isUnauthorized || skipRefresh) {
      return handler.next(err);
    }

    // Anonymous 401s (badge polls before login) must not fire session-expired
    // and wipe an in-flight OTP flow (FR-JRN-06).
    final existingRefresh = await _storage.getRefreshToken();
    if (existingRefresh == null || existingRefresh.isEmpty) {
      return handler.next(err);
    }

    final String? newToken;
    try {
      newToken = await _refreshToken();
    } catch (_) {
      // Could not reach the server to renew: keep the session, fail this one.
      return handler.next(err);
    }
    if (newToken == null) {
      await _storage.clearSession();
      onSessionExpired?.call();
      return handler.next(err);
    }

    final retryOptions = err.requestOptions;
    retryOptions.headers['Authorization'] = 'Bearer $newToken';

    try {
      final response = await _dio.fetch<dynamic>(retryOptions);
      return handler.resolve(response);
    } on DioException catch (retryError) {
      return handler.next(retryError);
    }
  }
}
