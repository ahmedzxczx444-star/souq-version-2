import '../../../core/network/api_client.dart';
import '../../../core/network/api_endpoints.dart';
import '../../../shared/models/auth_response.dart';

class RegisterResult {
  RegisterResult({required this.email, required this.requiresOtpVerification});

  final String email;
  final bool requiresOtpVerification;
}

/// Mirrors the `auth` section of src/services/api.ts 1:1 against
/// server.ts's /api/auth/* handlers.
class AuthRepository {
  AuthRepository(this._client);

  final ApiClient _client;

  Future<AuthResponse> login({
    required String email,
    required String password,
    String? captchaToken,
  }) async {
    final res = await _client.post(ApiEndpoints.login, data: {
      'email': email,
      'password': password,
      if (captchaToken != null) 'captchaToken': captchaToken,
    });
    return AuthResponse.fromJson(res.data as Map<String, dynamic>);
  }

  /// [extra] carries the dealer-only fields (phone, whatsapp_number,
  /// branches_count, address, latitude, longitude, logo, business_type,
  /// dealer_category) exactly as server.ts's POST /api/auth/register
  /// expects them — see AuthScreen.tsx's handleSubmit for the full payload
  /// shape when role == 'dealer'. [acceptTerms] is the user's explicit
  /// acceptance of the Terms of Use and Privacy Policy; the server refuses
  /// the account unless it is true.
  Future<RegisterResult> register({
    required String email,
    required String password,
    required String name,
    required String role,
    required bool acceptTerms,
    String? captchaToken,
    Map<String, dynamic> extra = const {},
  }) async {
    final res = await _client.post(ApiEndpoints.register, data: {
      'email': email,
      'password': password,
      'name': name,
      'role': role,
      'accept_terms': acceptTerms,
      if (captchaToken != null) 'captchaToken': captchaToken,
      ...extra,
    });
    final body = res.data as Map<String, dynamic>;
    return RegisterResult(
      email: body['email'] as String,
      requiresOtpVerification: body['requiresOtpVerification'] == true,
    );
  }

  Future<void> sendOtp(String email, String purpose) =>
      _client.post(ApiEndpoints.sendOtp, data: {'email': email, 'purpose': purpose});

  Future<void> resendOtp(String email, String purpose) =>
      _client.post(ApiEndpoints.resendOtp, data: {'email': email, 'purpose': purpose});

  /// Returns a populated [AuthResponse] only when purpose == 'register' —
  /// forgot-password OTPs are verified via [resetPassword] instead (see
  /// server.ts POST /api/auth/verify-otp: it only signs a JWT for the
  /// register purpose).
  Future<AuthResponse?> verifyOtp({
    required String email,
    required String otp,
    required String purpose,
  }) async {
    final res = await _client.post(ApiEndpoints.verifyOtp, data: {
      'email': email,
      'otp': otp,
      'purpose': purpose,
    });
    if (purpose != 'register') return null;
    return AuthResponse.fromJson(res.data as Map<String, dynamic>);
  }

  Future<void> forgotPassword(String email) =>
      _client.post(ApiEndpoints.forgotPassword, data: {'email': email});

  Future<void> resetPassword({
    required String email,
    required String otp,
    required String password,
  }) =>
      _client.post(ApiEndpoints.resetPassword, data: {
        'email': email,
        'otp': otp,
        'password': password,
      });

  /// Returns the new session token: the change signs out every other device
  /// and invalidates the token this device used for the call.
  Future<String?> changePassword({required String currentPassword, required String newPassword}) async {
    final res = await _client.post(ApiEndpoints.changePassword, data: {
      'currentPassword': currentPassword,
      'newPassword': newPassword,
    });
    final data = res.data;
    return data is Map && data['token'] is String ? data['token'] as String : null;
  }

  /// Swaps the stored, still-valid token for a fresh one (7-day tokens,
  /// renewed when the app starts). A 401 here means the server ended the
  /// session; ApiClient's interceptor then signs the user out.
  Future<String?> refreshToken() async {
    final res = await _client.post(ApiEndpoints.refresh);
    final data = res.data;
    return data is Map && data['token'] is String ? data['token'] as String : null;
  }

  /// Ends every session, including the one making the call.
  Future<void> logoutAll() => _client.post(ApiEndpoints.logoutAll);

  /// Permanently closes the signed-in account (POST /api/auth/delete-account).
  Future<void> deleteAccount(String password) =>
      _client.post(ApiEndpoints.deleteAccount, data: {'password': password});
}
