import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../landlord/landlord_repository.dart' show Bank;

Map<String, dynamic> _m(Object? v) => Map<String, dynamic>.from(v as Map);

/// A facility manager, as the property owner sees them.
class FacilityManager {
  FacilityManager.fromJson(Map<String, dynamic> j)
    : id = j['id'] as int,
      fullName = j['fullName'] as String,
      email = j['email'] as String,
      phone = j['phone'] as String? ?? '',
      status = j['status'] as String? ?? 'invited',
      payoutBank = (j['payoutAccount'] as Map?)?['bankName'] as String?,
      payoutEnding = (j['payoutAccount'] as Map?)?['accountEnding'] as String?,
      payoutSchedule = j['payoutSchedule'] as String? ?? 'daily',
      propertyId = j['propertyId'] as int?;

  final int id;
  final String fullName;
  final String email;
  final String phone;

  /// invited (hasn't set a password yet) | active
  final String status;
  final String? payoutBank;
  final String? payoutEnding;
  final String payoutSchedule;
  final int? propertyId;
  bool get hasPayout => payoutBank != null;
}

/// A common meter with its setup (owner and facility manager views).
class CommonMeter {
  CommonMeter.fromJson(Map<String, dynamic> j)
    : meterId = j['meterId'] as String,
      address = j['address'] as String? ?? '',
      commonLabel = j['commonLabel'] as String?,
      relayState = j['relayState'] as String? ?? 'connected',
      deliveryMode = j['deliveryMode'] as String? ?? 'ota',
      common = CommonInfo.fromJson(_m(j['common']));

  final String meterId;
  final String address;
  final String? commonLabel;
  final String relayState;
  final String deliveryMode;
  final CommonInfo common;
  String get title => common.label;
}

/// In a property with several owners, a change can wait for the other owners' approval.
const pendingApprovalMessage = 'Sent to the other owners. It takes effect once owners of more than half the flats approve.';

bool _pending(Map<String, dynamic> r) => r['pending'] == true;
CommonMeter? _meterOrPending(Map<String, dynamic> r) => _pending(r) ? null : CommonMeter.fromJson(_m(r['meter']));

class OwnerFacilityRepository {
  OwnerFacilityRepository(this._api);
  final ApiClient _api;

  Future<List<FacilityManager>> facilityManagers() async =>
      ((await _api.get('/v1/landlord/facility-managers'))['facilityManagers'] as List)
          .map((f) => FacilityManager.fromJson(_m(f)))
          .toList();

  /// Null when it went to the property's owners for approval.
  Future<FacilityManager?> invite({required String fullName, required String email, required String phone, int? propertyId}) async {
    final r = await _api.post('/v1/landlord/facility-managers', {
      'fullName': fullName,
      'email': email,
      'phone': phone,
      'propertyId': ?propertyId,
    });
    return _pending(r) ? null : FacilityManager.fromJson(_m(r['facilityManager']));
  }

  Future<void> resendInvite(int id) => _api.post('/v1/landlord/facility-managers/$id/resend');

  /// False when it went to the property's owners for approval.
  Future<bool> remove(int id) async => !_pending(await _api.delete('/v1/landlord/facility-managers/$id'));

  Future<List<CommonMeter>> commonMeters() async =>
      ((await _api.get('/v1/landlord/common-meters'))['commonMeters'] as List).map((m) => CommonMeter.fromJson(_m(m))).toList();

  Future<CommonMeter> commonMeter(String meterId) async =>
      CommonMeter.fromJson(_m((await _api.get('/v1/landlord/common-meters/$meterId'))['meter']));

  // These return null when the change went to the property's owners for approval.
  Future<CommonMeter?> addCommonMeter(Map<String, dynamic> body) async =>
      _meterOrPending(await _api.post('/v1/landlord/common-meters', body));

  Future<CommonMeter?> updateCommonMeter(String meterId, Map<String, dynamic> body) async =>
      _meterOrPending(await _api.patch('/v1/landlord/common-meters/$meterId', body));

  Future<CommonMeter?> setPlan(String meterId, CommonPlan plan) async =>
      _meterOrPending(await _api.put('/v1/landlord/common-meters/$meterId/plan', plan.toJson()));

  Future<CommonMeter> decide(String meterId, {required bool approve}) async => CommonMeter.fromJson(
    _m((await _api.post('/v1/landlord/common-meters/$meterId/plan/${approve ? 'approve' : 'reject'}'))['meter']),
  );
}

final ownerFacilityRepositoryProvider = Provider((ref) => OwnerFacilityRepository(ref.watch(apiClientProvider)));
final facilityManagersProvider = FutureProvider.autoDispose((ref) => ref.watch(ownerFacilityRepositoryProvider).facilityManagers());
final ownerCommonMetersProvider = FutureProvider.autoDispose((ref) => ref.watch(ownerFacilityRepositoryProvider).commonMeters());
final ownerCommonMeterProvider = FutureProvider.autoDispose.family<CommonMeter, String>(
  (ref, id) => ref.watch(ownerFacilityRepositoryProvider).commonMeter(id),
);

// ---- Facility manager -------------------------------------------------------------------

/// A meter in the owner's account, as the facility manager sees it (no tenant contacts).
class FmMeter {
  FmMeter.fromJson(Map<String, dynamic> j)
    : meterId = j['meterId'] as String,
      kind = j['kind'] as String? ?? 'tenant',
      address = j['address'] as String? ?? '',
      apartment = j['apartment'] as String? ?? '',
      commonLabel = j['commonLabel'] as String?,
      tenantName = j['tenantName'] as String?,
      status = j['status'] as String? ?? 'invited',
      relayState = j['relayState'] as String? ?? 'connected',
      deliveryMode = j['deliveryMode'] as String? ?? 'ota',
      isMine = j['isMine'] as bool? ?? false;

  final String meterId;
  final String kind;
  final String address;
  final String apartment;
  final String? commonLabel;
  final String? tenantName;
  final String status;
  final String relayState;
  final String deliveryMode;

  /// A common meter assigned to this facility manager.
  final bool isMine;
  bool get isCommon => kind == 'common';
  String get title => isCommon ? (commonLabel ?? 'Common meter') : (apartment.isEmpty ? 'Meter $meterId' : 'Apt $apartment');
}

class TamperToken {
  TamperToken.fromJson(Map<String, dynamic> j)
    : meterId = j['meterId'] as String,
      token = j['token'] as String,
      reason = j['reason'] as String? ?? '',
      delivery = j['delivery'] as String? ?? 'manual',
      by = j['by'] as String?,
      createdAt = j['createdAt'] as String?;

  final String meterId;
  final String token;
  final String reason;

  /// manual | ota_queued | ota_delivered | ota_failed
  final String delivery;
  final String? by;
  final String? createdAt;
}

class FmMeterDetail {
  FmMeterDetail(Map<String, dynamic> j)
    : meter = FmMeter.fromJson(_m(j['meter'])),
      live = j['live'] == null ? null : LiveReading.fromJson(_m(j['live'])),
      tamperTokens = ((j['tamperTokens'] as List?) ?? const []).map((t) => TamperToken.fromJson(_m(t))).toList(),
      common = j['common'] == null ? null : CommonInfo.fromJson(_m(j['common']));

  final FmMeter meter;
  final LiveReading? live;
  final List<TamperToken> tamperTokens;
  final CommonInfo? common;
}

class FmCommonDetail {
  FmCommonDetail(Map<String, dynamic> j)
    : meter = CommonMeter.fromJson(_m(j['meter'])),
      live = j['live'] == null ? null : LiveReading.fromJson(_m(j['live'])),
      purchases = ((j['purchases'] as List?) ?? const []).map((p) => Purchase.fromJson(_m(p))).toList();

  final CommonMeter meter;
  final LiveReading? live;
  final List<Purchase> purchases;
}

class FmProfile {
  FmProfile(Map<String, dynamic> j)
    : me = FacilityManager.fromJson(_m(j['facilityManager'])),
      ownerName = (j['owner'] as Map?)?['name'] as String? ?? '',
      ownerPhone = (j['owner'] as Map?)?['phone'] as String?;

  final FacilityManager me;
  final String ownerName;
  final String? ownerPhone;
}

class FmRepository {
  FmRepository(this._api);
  final ApiClient _api;

  Future<FmProfile> me() async => FmProfile(await _api.get('/v1/fm/me'));

  Future<List<FmMeter>> meters() async =>
      ((await _api.get('/v1/fm/meters'))['meters'] as List).map((m) => FmMeter.fromJson(_m(m))).toList();

  Future<FmMeterDetail> meter(String meterId) async => FmMeterDetail(await _api.get('/v1/fm/meters/$meterId'));

  Future<TamperToken> tamperToken(String meterId, {required String reason, required bool sendToMeter}) async =>
      TamperToken.fromJson(
        _m((await _api.post('/v1/fm/meters/$meterId/tamper-token', {'reason': reason, 'sendToMeter': sendToMeter}))['tamperToken']),
      );

  Future<List<TamperToken>> tamperTokens() async =>
      ((await _api.get('/v1/fm/tamper-tokens'))['data'] as List).map((t) => TamperToken.fromJson(_m(t))).toList();

  Future<List<CommonMeter>> commonMeters() async =>
      ((await _api.get('/v1/fm/common-meters'))['commonMeters'] as List).map((m) => CommonMeter.fromJson(_m(m))).toList();

  Future<FmCommonDetail> commonMeter(String meterId) async => FmCommonDetail(await _api.get('/v1/fm/common-meters/$meterId'));

  Future<void> proposePlan(String meterId, CommonPlan plan) => _api.post('/v1/fm/common-meters/$meterId/plan', plan.toJson());

  Future<Quote> quote(String meterId, double amount) async =>
      Quote.fromJson(_m((await _api.post('/v1/fm/common-meters/$meterId/quote', {'amount': amount}))['quote']));

  Future<Checkout> buy(String meterId, double amount, {String? channel}) async =>
      Checkout.fromJson(await _api.post('/v1/fm/common-meters/$meterId/purchases', {'amount': amount, 'channel': ?channel}));

  Future<Purchase> purchase(String reference) async =>
      Purchase.fromJson(_m((await _api.get('/v1/fm/purchases/$reference'))['purchase']));

  Future<List<Bank>> banks() async =>
      ((await _api.get('/v1/fm/banks'))['banks'] as List).map((b) => Bank(b['name'] as String, b['code'] as String)).toList();

  Future<({String sentTo, String? devCode, String accountName})> requestBank(String bankCode, String bankName, String accountNumber) async {
    final r = await _api.post('/v1/fm/bank/request', {'bankCode': bankCode, 'bankName': bankName, 'accountNumber': accountNumber});
    return (sentTo: r['sentTo'] as String? ?? '', devCode: r['devCode'] as String?, accountName: r['accountName'] as String? ?? '');
  }

  Future<void> confirmBank(String code) => _api.post('/v1/fm/bank/confirm', {'code': code});

  Future<List<AppNotification>> notifications() async =>
      ((await _api.get('/v1/fm/notifications'))['data'] as List).map((n) => AppNotification.fromJson(_m(n))).toList();

  Future<void> markNotificationsRead() => _api.post('/v1/fm/notifications/read');
}

final fmRepositoryProvider = Provider((ref) => FmRepository(ref.watch(apiClientProvider)));
final fmProfileProvider = FutureProvider.autoDispose((ref) => ref.watch(fmRepositoryProvider).me());
final fmMetersProvider = FutureProvider.autoDispose((ref) => ref.watch(fmRepositoryProvider).meters());
final fmMeterProvider = FutureProvider.autoDispose.family<FmMeterDetail, String>((ref, id) => ref.watch(fmRepositoryProvider).meter(id));
final fmCommonMetersProvider = FutureProvider.autoDispose((ref) => ref.watch(fmRepositoryProvider).commonMeters());
final fmCommonMeterProvider = FutureProvider.autoDispose.family<FmCommonDetail, String>(
  (ref, id) => ref.watch(fmRepositoryProvider).commonMeter(id),
);
final fmNotificationsProvider = FutureProvider.autoDispose((ref) => ref.watch(fmRepositoryProvider).notifications());
