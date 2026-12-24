import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';

class TenantDashboard {
  TenantDashboard(Map<String, dynamic> j)
    : tenant = TenantProfile.fromJson(Map<String, dynamic>.from(j['tenant'] as Map)),
      points = (j['points'] as num?)?.toDouble(),
      pointsB = (j['pointsB'] as num?)?.toDouble(),
      pointsNote = j['pointsNote'] as String?,
      monthUnits = ((j['month'] as Map?)?['units'] as num? ?? 0).toDouble(),
      monthSpend = ((j['month'] as Map?)?['spend'] as num? ?? 0).toDouble(),
      monthPurchases = (j['month'] as Map?)?['purchases'] as int? ?? 0,
      lastToken = j['lastToken'] == null ? null : Purchase.fromJson(Map<String, dynamic>.from(j['lastToken'] as Map)),
      recent = (j['recent'] as List).map((p) => Purchase.fromJson(Map<String, dynamic>.from(p as Map))).toList(),
      unread = j['unreadNotifications'] as int? ?? 0,
      facility = TenantFacility.from(j['facility']);

  final TenantProfile tenant;

  /// kWh left (GPRS meters only; null for manual-token meters).
  final double? points;

  /// Estimated kWh left on the second source (prepaid dual-source meters only).
  final double? pointsB;

  /// Caption under the units left, from the server (none when it has nothing to add).
  final String? pointsNote;
  final double monthUnits;
  final double monthSpend;
  final int monthPurchases;
  final Purchase? lastToken;
  final List<Purchase> recent;
  final int unread;

  /// The common meter serving this flat (pool, lights, lifts...), if any.
  final TenantFacility? facility;
}

class TenantRepository {
  TenantRepository(this._api);
  final ApiClient _api;

  Future<TenantDashboard> dashboard() async => TenantDashboard(await _api.get('/v1/tenant/dashboard'));

  Future<TenantProfile> me() async =>
      TenantProfile.fromJson(Map<String, dynamic>.from((await _api.get('/v1/tenant/me'))['tenant'] as Map));

  Future<TenantProfile> updateMe({String? firstName, String? lastName, String? email}) async {
    final r = await _api.patch('/v1/tenant/me', {'firstName': ?firstName, 'lastName': ?lastName, 'email': ?email});
    return TenantProfile.fromJson(Map<String, dynamic>.from(r['tenant'] as Map));
  }

  Future<LiveReading> live() async => LiveReading.fromJson(await _api.get('/v1/tenant/live'));

  Future<UsageReport> usage(String period, DateTime date) async =>
      UsageReport.fromJson(await _api.get('/v1/tenant/usage', query: {'period': period, 'date': _ymd(date)}));

  Future<UsageHistory> history(DateTime from, DateTime to) async =>
      UsageHistory.fromJson(await _api.get('/v1/tenant/usage/history', query: {'from': _ymd(from), 'to': _ymd(to)}));

  /// The history as an Excel file: bytes and a file name.
  Future<({Uint8List bytes, String fileName})> exportHistory(DateTime from, DateTime to) async {
    final r = await _api.getBytes('/v1/tenant/usage/history.xlsx', query: {'from': _ymd(from), 'to': _ymd(to)});
    return (bytes: r.bytes, fileName: r.fileName ?? 'smeter-history-${_ymd(from)}-to-${_ymd(to)}.xlsx');
  }

  Future<Quote> quote(double amount, {String source = 'a'}) async => Quote.fromJson(
    Map<String, dynamic>.from((await _api.post('/v1/tenant/quote', {'amount': amount, 'source': source}))['quote'] as Map),
  );

  Future<Checkout> buy(double amount, {String? channel, String source = 'a'}) async => Checkout.fromJson(
    await _api.post('/v1/tenant/purchases', {'amount': amount, 'channel': ?channel, 'source': source}),
  );

  /// Pay the outstanding GPRS service charge on its own.
  /// Pay the facility manager's monthly charge (common areas) on its own.
  Future<Checkout> payFacilityCharge({String? channel}) async =>
      Checkout.fromJson(await _api.post('/v1/tenant/facility-charge', {'channel': ?channel}));

  Future<Checkout> payServiceCharge({String? channel}) async =>
      Checkout.fromJson(await _api.post('/v1/tenant/service-charge', {'channel': ?channel}));

  Future<List<Purchase>> purchases({int page = 1}) async {
    final r = await _api.get('/v1/tenant/purchases', query: {'page': page, 'pageSize': 50});
    return (r['data'] as List).map((p) => Purchase.fromJson(Map<String, dynamic>.from(p as Map))).toList();
  }

  Future<Purchase> purchase(String reference) async => Purchase.fromJson(
    Map<String, dynamic>.from((await _api.get('/v1/tenant/purchases/$reference'))['purchase'] as Map),
  );

  Future<List<AppNotification>> notifications() async {
    final r = await _api.get('/v1/tenant/notifications');
    return (r['data'] as List).map((n) => AppNotification.fromJson(Map<String, dynamic>.from(n as Map))).toList();
  }

  Future<void> markNotificationsRead() => _api.post('/v1/tenant/notifications/read');
}

String _ymd(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

final tenantRepositoryProvider = Provider((ref) => TenantRepository(ref.watch(apiClientProvider)));

final tenantDashboardProvider = FutureProvider.autoDispose((ref) => ref.watch(tenantRepositoryProvider).dashboard());

final tenantProfileProvider = FutureProvider.autoDispose((ref) => ref.watch(tenantRepositoryProvider).me());

final tenantPurchasesProvider = FutureProvider.autoDispose((ref) => ref.watch(tenantRepositoryProvider).purchases());

final tenantNotificationsProvider = FutureProvider.autoDispose(
  (ref) => ref.watch(tenantRepositoryProvider).notifications(),
);

typedef UsageArgs = ({String period, DateTime date});

final usageProvider = FutureProvider.autoDispose.family<UsageReport, UsageArgs>(
  (ref, args) => ref.watch(tenantRepositoryProvider).usage(args.period, args.date),
);

typedef HistoryArgs = ({DateTime from, DateTime to});

final usageHistoryProvider = FutureProvider.autoDispose.family<UsageHistory, HistoryArgs>(
  (ref, args) => ref.watch(tenantRepositoryProvider).history(args.from, args.to),
);

final purchaseProvider = FutureProvider.autoDispose.family<Purchase, String>(
  (ref, reference) => ref.watch(tenantRepositoryProvider).purchase(reference),
);
