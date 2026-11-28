import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/auth_response.dart';
import '../models/user.dart';
import 'core_providers.dart';

/// Holds the signed-in user (or null). Backed by TokenStorage
/// (flutter_secure_storage) so it survives app restarts, mirroring the
/// website's localStorage("user"/"token") pair in src/App.tsx.
class AuthNotifier extends AsyncNotifier<User?> {
  @override
  FutureOr<User?> build() async {
    final storage = ref.watch(tokenStorageProvider);
    final token = await storage.readToken();
    if (token == null) return null;
    final user = await storage.readUser();
    if (user != null) Future.microtask(_renewSession);
    return user;
  }

  /// Keeps an active session alive: tokens last 7 days and are renewed on
  /// every start. Offline or a server error leaves the stored token as it
  /// is; a refused token signs out through ApiClient's 401 handler.
  Future<void> _renewSession() async {
    try {
      final fresh = await ref.read(authRepositoryProvider).refreshToken();
      if (fresh != null) await ref.read(tokenStorageProvider).saveToken(fresh);
    } catch (_) {
      // Network or server trouble: try again on the next start.
    }
  }

  Future<void> applyAuthResponse(AuthResponse response) async {
    await ref.read(tokenStorageProvider).save(token: response.token, user: response.user);
    state = AsyncData(response.user);
  }

  Future<void> logout() async {
    await ref.read(tokenStorageProvider).clear();
    state = const AsyncData(null);
  }

  /// Called by ApiClient's 401 interceptor. A 401 means the session is gone
  /// (expired after 7 days without a start, or ended by the server) and the
  /// user must sign in again.
  void forceLogout() {
    unawaited(logout());
  }
}

final authProvider = AsyncNotifierProvider<AuthNotifier, User?>(AuthNotifier.new);
