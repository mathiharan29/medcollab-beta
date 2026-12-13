import 'dart:async';
import 'dart:developer' as developer;
import 'dart:io' show HandshakeException, HttpException, SocketException;

import 'package:flutter/foundation.dart' show visibleForTesting;

import 'package:dio/dio.dart';
import 'package:medcollab_app/core/config/env_config.dart';
import 'package:medcollab_app/core/constants/api_endpoints.dart';
import 'package:medcollab_app/core/constants/app_constants.dart';
import 'package:medcollab_app/core/error/app_exception.dart';
import 'package:medcollab_app/core/network/api_response.dart';
import 'package:medcollab_app/core/network/auth_interceptor.dart';
import 'package:medcollab_app/core/network/shared_fetch.dart';
import 'package:medcollab_app/core/storage/secure_storage_service.dart';

/// HTTP client for the MedCollab REST API.
///
/// All endpoints return the standard `{ success, message, data }` envelope.
class ApiClient {
  ApiClient({
    required SecureStorageService storage,
    Dio? dio,
  }) : _storage = storage {
    _dio = dio ??
        Dio(
          BaseOptions(
            baseUrl: EnvConfig.apiBaseUrl,
            connectTimeout: AppConstants.connectTimeout,
            receiveTimeout: AppConstants.receiveTimeout,
            headers: const {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
            },
          ),
        );

    _dio.interceptors.clear();
    // Writes change server state: drop shared list results both when a write
    // starts and when it lands, so no screen reuses a pre-write list.
    _dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          if (_isWrite(options)) SharedFetch.invalidateAll();
          handler.next(options);
        },
        onResponse: (response, handler) {
          if (_isWrite(response.requestOptions)) SharedFetch.invalidateAll();
          handler.next(response);
        },
      ),
    );
    _dio.interceptors.add(
      AuthInterceptor(
        storage: _storage,
        dio: _dio,
        refreshToken: _refreshAccessToken,
        // Read callbacks at invoke time — callers assign these after construct.
        onSessionExpired: () => onSessionExpired?.call(),
        onAccessTokenRefreshed: (token) async =>
            onAccessTokenRefreshed?.call(token),
      ),
    );

    if (EnvConfig.enableApiLogging && !EnvConfig.isProduction) {
      _dio.interceptors.add(
        LogInterceptor(
          requestBody: true,
          responseBody: true,
          logPrint: (obj) => developer.log('[Dio] $obj'),
        ),
      );
    }
  }

  final SecureStorageService _storage;
  late final Dio _dio;

  AccessTokenRefreshedCallback? onAccessTokenRefreshed;
  SessionExpiredCallback? onSessionExpired;

  Future<String?>? _refreshInFlight;

  Dio get dio => _dio;

  Future<ApiResponse<T>> get<T>(
    String path, {
    Map<String, dynamic>? queryParameters,
    T Function(Map<String, dynamic> json)? parser,
    Options? options,
  }) async {
    return _request(
      () => _dio.get<Map<String, dynamic>>(
        path,
        queryParameters: queryParameters,
        options: options,
      ),
      parser: parser,
      // Reading is safe to repeat: also retry a dropped connection.
      idempotent: true,
    );
  }

  Future<ApiResponse<T>> post<T>(
    String path, {
    Object? data,
    Map<String, dynamic>? queryParameters,
    T Function(Map<String, dynamic> json)? parser,
    Options? options,
  }) async {
    return _request(
      () => _dio.post<Map<String, dynamic>>(
        path,
        data: data,
        queryParameters: queryParameters,
        options: options,
      ),
      parser: parser,
    );
  }

  Future<ApiResponse<T>> put<T>(
    String path, {
    Object? data,
    Map<String, dynamic>? queryParameters,
    T Function(Map<String, dynamic> json)? parser,
    Options? options,
  }) async {
    return _request(
      () => _dio.put<Map<String, dynamic>>(
        path,
        data: data,
        queryParameters: queryParameters,
        options: options,
      ),
      parser: parser,
    );
  }

  Future<ApiResponse<T>> patch<T>(
    String path, {
    Object? data,
    Map<String, dynamic>? queryParameters,
    T Function(Map<String, dynamic> json)? parser,
    Options? options,
  }) async {
    return _request(
      () => _dio.patch<Map<String, dynamic>>(
        path,
        data: data,
        queryParameters: queryParameters,
        options: options,
      ),
      parser: parser,
    );
  }

  Future<ApiResponse<T>> delete<T>(
    String path, {
    Object? data,
    Map<String, dynamic>? queryParameters,
    T Function(Map<String, dynamic> json)? parser,
    Options? options,
  }) async {
    return _request(
      () => _dio.delete<Map<String, dynamic>>(
        path,
        data: data,
        queryParameters: queryParameters,
        options: options,
      ),
      parser: parser,
    );
  }

  /// Multipart upload for `POST /api/media/upload`.
  Future<ApiResponse<T>> upload<T>(
    String path, {
    required FormData formData,
    T Function(Map<String, dynamic> json)? parser,
    void Function(int, int)? onSendProgress,
  }) async {
    return _request(
      () => _dio.post<Map<String, dynamic>>(
        path,
        data: formData,
        onSendProgress: onSendProgress,
        options: Options(contentType: 'multipart/form-data'),
      ),
      parser: parser,
    );
  }

  Future<ApiResponse<T>> _request<T>(
    Future<Response<Map<String, dynamic>>> Function() call, {
    T Function(Map<String, dynamic> json)? parser,
    bool idempotent = false,
  }) async {
    DioException? lastError;

    for (var attempt = 0; attempt <= AppConstants.networkMaxRetries; attempt++) {
      try {
        final response = await call();
        final body = response.data;

        if (body == null) {
          throw const UnknownException('Empty response from server');
        }

        return ApiResponse.fromJson(body, parser);
      } on DioException catch (e) {
        lastError = e;

        // Only retry when the request never reached the server (safe to resend).
        // A cold-starting host refuses/stalls the first connections, then wakes.
        final retryable = _isRetryableConnectionError(e) ||
            (idempotent && isDroppedConnection(e));
        if (!retryable || attempt == AppConstants.networkMaxRetries) {
          throw _mapDioError(e);
        }

        final delay = AppConstants.networkRetryBaseDelay * (attempt + 1);
        developer.log(
          '[Dio] connection failed (attempt ${attempt + 1}) — '
          'retrying in ${delay.inSeconds}s (server may be waking up)',
        );
        await Future<void>.delayed(delay);
      }
    }

    // Unreachable, but keeps the analyzer satisfied.
    throw _mapDioError(lastError!);
  }

  /// Beta 12-14 (items 3, 4): the phone reused a connection that the network
  /// had already closed (the app was idle or in the background, or the phone
  /// switched between Wi-Fi and mobile data). The request fails at once with
  /// "Connection closed / reset" and the first screen opened showed "Could
  /// not load …" until pulled again. A read is simply sent again.
  @visibleForTesting
  static bool isDroppedConnection(DioException e) {
    if (e.response != null) return false; // the server answered
    if (e.type == DioExceptionType.connectionError) return true;
    if (e.type != DioExceptionType.unknown) return false;
    final err = e.error;
    if (err is SocketException || err is HttpException || err is HandshakeException) {
      return true;
    }
    final text = '${err ?? ''} ${e.message ?? ''}'.toLowerCase();
    return text.contains('connection closed') ||
        text.contains('connection reset') ||
        text.contains('broken pipe') ||
        text.contains('connection abort');
  }

  /// True when the request failed to reach the server (no partial send).
  /// These are safe to retry even for POST/PUT because the server never
  /// received the request.

  bool _isRetryableConnectionError(DioException e) {
    return e.type == DioExceptionType.connectionError ||
        e.type == DioExceptionType.connectionTimeout;
  }

  AppException _mapDioError(DioException error) {
    final response = error.response;
    final data = response?.data;

    // The hosting edge answered, not Vocle (server stopped or redeploying):
    // Railway's raw "Application not found" must never reach the doctor.
    if (isHostingFallback(response)) {
      return const NetworkException(serverUnavailableMessage);
    }

    if (data is Map<String, dynamic>) {
      final apiResponse = ApiResponse<dynamic>.fromJson(data, null);
      if (!apiResponse.success) {
        final status = response?.statusCode;
        if (status == 401) {
          return UnauthorizedException(apiResponse.message);
        }
        if (status == 403) {
          return ForbiddenException(apiResponse.message);
        }
        if (status == 404) {
          return NotFoundException(apiResponse.message);
        }
        if (status == 409) {
          return ConflictException(apiResponse.message);
        }
        if (status == 400 || status == 422) {
          return ValidationException(
            apiResponse.message,
            errors: apiResponse.errors,
          );
        }
        return ServerException(apiResponse.message);
      }
    }

    switch (error.type) {
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
        return const NetworkException('Connection timed out');
      case DioExceptionType.connectionError:
        final detail = error.message?.trim();
        if (EnvConfig.isProduction || EnvConfig.hasProductionApiUrl) {
          return NetworkException(
            'Cannot reach the server at ${EnvConfig.apiBaseUrl}. '
            'Check your internet connection and try again. '
            'If this keeps happening, reinstall the latest app build.'
            '${detail != null && detail.isNotEmpty ? ' ($detail)' : ''}',
          );
        }
        return NetworkException(
          'Cannot reach the API at ${EnvConfig.apiBaseUrl}. '
          'Start the backend (npm run dev in medcollab-backend). '
          'On a physical phone, use your PC IP: '
          '--dart-define=API_BASE_URL=http://192.168.x.x:5000',
        );
      case DioExceptionType.cancel:
        return const NetworkException('Request cancelled');
      default:
        return NetworkException(
          error.message ?? 'Network request failed',
        );
    }
  }

  static const serverUnavailableMessage =
      'Vocle server is unavailable right now. Please try again in a few minutes.';

  /// A response from the hosting platform's edge instead of the Vocle API:
  /// Railway marks it with `x-railway-fallback`, or the body is its
  /// "Application not found" / "failed to respond" page (no API envelope).
  static bool isHostingFallback(Response<dynamic>? response) {
    if (response == null) return false;
    if (response.headers.value('x-railway-fallback') == 'true') return true;
    final status = response.statusCode ?? 0;
    if (status != 404 && status != 502 && status != 503) return false;
    final data = response.data;
    final message = data is Map ? '${data['message'] ?? ''}' : '${data ?? ''}';
    final hasEnvelope = data is Map && data.containsKey('success');
    return !hasEnvelope &&
        (message.contains('Application not found') || message.contains('Application failed to respond'));
  }

  static bool _isWrite(RequestOptions o) =>
      o.method.toUpperCase() != 'GET' &&
      o.path != ApiEndpoints.refreshToken;

  /// Called by [AuthInterceptor] on 401 — exchanges refresh token for new access token.
  Future<String?> _refreshAccessToken() {
    return _refreshInFlight ??= _performTokenRefresh().whenComplete(() {
      _refreshInFlight = null;
    });
  }

  Future<String?> _performTokenRefresh() async {
    final refreshToken = await _storage.getRefreshToken();
    if (refreshToken == null) return null;

    try {
      final response = await _dio.post<Map<String, dynamic>>(
        ApiEndpoints.refreshToken,
        data: {'refreshToken': refreshToken},
        options: Options(
          headers: const {'Authorization': ''},
          extra: const {'skipAuth': true, 'skipRefresh': true},
        ),
      );

      final body = response.data;
      if (body == null || body['success'] != true) return null;

      final data = body['data'] as Map<String, dynamic>?;
      final newToken = data?['accessToken'] as String?;
      if (newToken != null) {
        await _storage.saveAccessToken(newToken);
        // The socket reconnect with the new token runs alongside the retried
        // request; awaiting it delayed every post-refresh call by ~0.6s and
        // held the cold-start Home screen (REQ 13).
        final refreshed = onAccessTokenRefreshed;
        if (refreshed != null) {
          unawaited(refreshed(newToken).catchError((Object _) {}));
        }
      }
      return newToken;
    } on DioException catch (e) {
      // Beta 12-14: no answer (connection dropped) is not "session expired".
      // Signing the doctor out over a network blip lost their place; the
      // caller now keeps the session and reports the request as failed.
      if (e.response == null) rethrow;
      return null;
    }
  }
}
