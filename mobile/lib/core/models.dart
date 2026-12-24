// Plain data classes mirroring the API's JSON.

double? _d(Object? v) => v == null ? null : (v as num).toDouble();

/// A power source a meter measures: one normally, two with the dual-source accessory.
class PowerSource {
  const PowerSource({required this.key, required this.label, required this.prepaid});

  PowerSource.fromJson(Map<String, dynamic> j)
    : key = j['key'] as String? ?? 'a',
      label = j['label'] as String? ?? 'PO 1',
      prepaid = j['prepaid'] as bool? ?? true;

  /// 'a' (the meter's main supply) or 'b' (the accessory's).
  final String key;
  final String label;

  /// Whether this source is sold as prepaid tokens (source A always is).
  final bool prepaid;

  static List<PowerSource> listFrom(Object? j) => [
    for (final s in (j as List? ?? const [])) PowerSource.fromJson(Map<String, dynamic>.from(s as Map)),
  ];
}

/// Which power option (PO 1 / PO 2) a two-option meter is running on. During a
/// demo started from the admin dashboard, [switchesAt] is when it moves to [next].
class ActivePower {
  ActivePower.fromJson(Map<String, dynamic> j)
    : source = j['source'] as String? ?? 'a',
      label = j['label'] as String? ?? 'PO 1',
      next = j['next'] as String?,
      switchesAt = DateTime.tryParse(j['switchesAt'] as String? ?? '')?.toLocal(),
      demo = j['demo'] as bool? ?? false;

  static ActivePower? from(Object? j) => j is Map ? ActivePower.fromJson(Map<String, dynamic>.from(j)) : null;

  final String source;
  final String label;
  final String? next;
  final DateTime? switchesAt;
  final bool demo;
}

class Purchase {
  Purchase.fromJson(Map<String, dynamic> j)
    : reference = j['reference'] as String,
      meterId = j['meterId'] as String,
      status = j['status'] as String,
      kind = j['kind'] as String? ?? 'units',
      source = j['source'] as String? ?? 'a',
      initiatedBy = j['initiatedBy'] as String? ?? 'tenant',
      amount = _d(j['amount']) ?? 0,
      debtRecovered = _d(j['debtRecovered']) ?? 0,
      energyAmount = _d(j['energyAmount']) ?? 0,
      fee = _d(j['fee']) ?? 0,
      feeBearer = j['feeBearer'] as String? ?? 'tenant',
      serviceCharge = _d(j['serviceCharge']) ?? 0,
      serviceDays = _d(j['serviceDays']) ?? 0,
      total = _d(j['total']) ?? 0,
      unitPrice = _d(j['unitPrice']) ?? 0,
      units = _d(j['units']),
      token = j['token'] as String?,
      delivery = j['delivery'] as String?,
      receiptId = j['receiptId'] as String?,
      failureReason = j['failureReason'] as String?,
      createdAt = j['createdAt'] as String?,
      vendedAt = j['vendedAt'] as String?,
      landlordNet = _d(j['landlordNet']),
      ownerServiceCharge = _d(j['ownerServiceCharge']) ?? 0,
      markup = _d(j['markup']);

  final String reference;
  final String meterId;
  final String status;

  /// 'units' (a power purchase) or 'service' (the GPRS service charge on its own).
  final String kind;

  /// Which power source the units are for ('a' main, 'b' second source).
  final String source;
  final String initiatedBy;
  final double amount;
  final double debtRecovered;
  final double energyAmount;
  final double fee;
  final String feeBearer;

  /// GPRS service charge the buyer paid in this payment.
  final double serviceCharge;

  /// Days of service paid ahead (per-purchase charging).
  final double serviceDays;
  final double total;
  final double unitPrice;
  final double? units;
  final String? token;
  final String? delivery;
  final String? receiptId;
  final String? failureReason;
  final String? createdAt;
  final String? vendedAt;
  final double? landlordNet;

  /// Service charge taken from the owner's share (owner's view).
  final double ownerServiceCharge;
  final double? markup;

  bool get isService => kind == 'service';
  bool get isFinal => status == 'vended' || status == 'failed' || status == 'abandoned';
}

class Quote {
  Quote.fromJson(Map<String, dynamic> j)
    : amount = _d(j['amount'])!,
      debtRecovered = _d(j['debtRecovered']) ?? 0,
      energyAmount = _d(j['energyAmount'])!,
      units = _d(j['units'])!,
      fee = _d(j['fee'])!,
      feeBearer = j['feeBearer'] as String,
      serviceCharge = _d(j['serviceCharge']) ?? 0,
      serviceDays = _d(j['serviceDays']) ?? 0,
      commonLevy = _d(j['commonLevy']) ?? 0,
      total = _d(j['total'])!;

  final double amount;
  final double debtRecovered;
  final double energyAmount;
  final double units;
  final double fee;
  final String feeBearer;
  final double serviceCharge;
  final double serviceDays;

  /// Common-area levy (pool, lights, lifts...), added on top.
  final double commonLevy;
  final double total;
}

/// How a common meter's power is paid for. type: levy | owner | fm_charge | mixed.
class CommonPlan {
  const CommonPlan({required this.type, this.levyPerKwh = 0, this.fmMonthlyCharge = 0, this.thresholdPercent, this.ownerMonthly = 0});

  CommonPlan.fromJson(Map<String, dynamic> j)
    : type = j['type'] as String? ?? 'owner',
      levyPerKwh = _d(j['levyPerKwh']) ?? 0,
      fmMonthlyCharge = _d(j['fmMonthlyCharge']) ?? 0,
      thresholdPercent = _d(j['thresholdPercent']),
      ownerMonthly = _d(j['ownerMonthly']) ?? 0;

  static CommonPlan? from(Object? j) => j is Map ? CommonPlan.fromJson(Map<String, dynamic>.from(j)) : null;

  final String type;
  final double levyPerKwh;
  final double fmMonthlyCharge;
  final double? thresholdPercent;

  /// Several owners: the common meter's monthly power, split between them by flats.
  final double ownerMonthly;

  static const labels = {
    'levy': 'Spread per kWh across tenants',
    'owner': 'Owner pays',
    'fm_charge': 'Facility manager service charge',
    'mixed': 'Mixed: owner pays below an occupancy level',
  };

  String get label => labels[type] ?? type;

  /// One line with the amounts, e.g. "₦20 per kWh on tenants' purchases".
  String get summary => switch (type) {
    'levy' => '₦${_money(levyPerKwh)} per kWh on tenants’ purchases',
    'fm_charge' => '₦${_money(fmMonthlyCharge)} a month per occupied flat, paid to the facility manager',
    'mixed' => 'Owner pays below ${_money(thresholdPercent ?? 0)}% occupancy; ₦${_money(levyPerKwh)} per kWh at or above it'
        '${ownerMonthly > 0 ? ' (₦${_money(ownerMonthly)} a month split between owners)' : ''}',
    _ => ownerMonthly > 0
        ? '₦${_money(ownerMonthly)} a month, split between the owners by flats'
        : 'The owner buys the common meter’s tokens',
  };

  Map<String, dynamic> toJson() => {
    'type': type,
    if (type == 'levy' || type == 'mixed') 'levyPerKwh': levyPerKwh,
    if (type == 'fm_charge') 'fmMonthlyCharge': fmMonthlyCharge,
    if (type == 'mixed') 'thresholdPercent': thresholdPercent,
    if ((type == 'owner' || type == 'mixed') && ownerMonthly > 0) 'ownerMonthly': ownerMonthly,
  };
}

String _money(double v) => v == v.roundToDouble() ? v.toStringAsFixed(0) : v.toStringAsFixed(2);

/// A common meter's setup: what it powers, the flats it serves and its plan.
class CommonInfo {
  CommonInfo.fromJson(Map<String, dynamic> j)
    : label = j['label'] as String? ?? 'Common areas',
      served = [
        for (final m in (j['servedMeters'] as List? ?? const []))
          (meterId: (m as Map)['meterId'] as String, apartment: m['apartment'] as String? ?? '', occupied: m['occupied'] as bool? ?? false),
      ],
      occupiedCount = ((j['occupancy'] as Map?)?['occupied'] as num? ?? 0).toInt(),
      servedCount = ((j['occupancy'] as Map?)?['served'] as num? ?? 0).toInt(),
      occupancyPercent = _d((j['occupancy'] as Map?)?['percent']) ?? 0,
      facilityManagerId = (j['facilityManager'] as Map?)?['id'] as int?,
      facilityManagerName = (j['facilityManager'] as Map?)?['fullName'] as String?,
      plan = CommonPlan.from(j['plan']),
      proposedPlan = CommonPlan.from(j['proposedPlan']),
      paidBy = j['paidBy'] as String? ?? 'not set',
      levyTopUps = ((j['last30Days'] as Map?)?['levyTopUps'] as num? ?? 0).toInt(),
      levyAmount = _d((j['last30Days'] as Map?)?['amount']) ?? 0,
      levyUnits = _d((j['last30Days'] as Map?)?['units']) ?? 0,
      propertyId = (j['property'] as Map?)?['id'] as int?,
      propertyName = (j['property'] as Map?)?['name'] as String?,
      payeeLabel = (j['payee'] as Map?)?['label'] as String?,
      ownerShares = [
        for (final x in (j['ownerShares'] as List? ?? const []))
          (owner: (x as Map)['owner'] as String? ?? '', flats: (x['flats'] as num? ?? 0).toInt(), monthly: _d(x['monthly']) ?? 0, due: _d(x['due']) ?? 0),
      ];

  final String label;
  final List<({String meterId, String apartment, bool occupied})> served;
  final int occupiedCount;
  final int servedCount;
  final double occupancyPercent;
  final int? facilityManagerId;
  final String? facilityManagerName;
  final CommonPlan? plan;

  /// The facility manager's proposal awaiting the owner, if any.
  final CommonPlan? proposedPlan;

  /// Who is paying for it right now: tenants (levy) | owner | facility manager | not set.
  final String paidBy;
  final int levyTopUps;
  final double levyAmount;
  final double levyUnits;

  /// The property (several owners) this common meter belongs to, if any.
  final int? propertyId;
  final String? propertyName;

  /// Who receives this common meter's money (a property's main owner chooses it).
  final String? payeeLabel;

  /// Each owner's monthly share and what they still owe (owner-pays split by flats).
  final List<({String owner, int flats, double monthly, double due})> ownerShares;
}

/// What a tenant sees about the common meter that serves their flat.
class TenantFacility {
  TenantFacility.fromJson(Map<String, dynamic> j)
    : commonLabel = j['commonLabel'] as String? ?? 'Common areas',
      planType = (j['plan'] as Map?)?['type'] as String?,
      levyPerKwh = _d(j['levyPerKwh']) ?? 0,
      fmChargeMonthly = _d(j['fmChargeMonthly']) ?? 0,
      fmChargeDue = _d(j['fmChargeDue']) ?? 0;

  static TenantFacility? from(Object? j) => j is Map ? TenantFacility.fromJson(Map<String, dynamic>.from(j)) : null;

  final String commonLabel;
  final String? planType;
  final double levyPerKwh;
  final double fmChargeMonthly;
  final double fmChargeDue;
}

/// GPRS service charge that keeps an automatic-delivery meter online.
class MeterService {
  MeterService.fromJson(Map<String, dynamic> j)
    : gprs = j['gprs'] as bool? ?? false,
      payer = j['payer'] as String? ?? 'owner',
      monthlyFee = _d(j['monthlyFee']) ?? 0,
      due = _d(j['due']) ?? 0,
      ownerDue = _d(j['ownerDue']) ?? 0,
      billedUntil = j['billedUntil'] as String?;

  static MeterService? from(Object? j) => j == null ? null : MeterService.fromJson(Map<String, dynamic>.from(j as Map));

  final bool gprs;

  /// owner | tenant_monthly | tenant_per_purchase
  final String payer;
  final double monthlyFee;

  /// The tenant's unpaid service charge.
  final double due;

  /// The owner's unpaid service charge (owner's view only).
  final double ownerDue;
  final String? billedUntil;
}

class TenantProfile {
  TenantProfile.fromJson(Map<String, dynamic> j)
    : meterId = j['meterId'] as String,
      address = j['address'] as String? ?? '',
      apartment = j['apartment'] as String? ?? '',
      firstName = j['firstName'] as String?,
      lastName = j['lastName'] as String?,
      email = j['email'] as String?,
      phone = j['phone'] as String? ?? '',
      debt = _d(j['debt']) ?? 0,
      debtRecoveryPercent = _d(j['debtRecoveryPercent']) ?? 0,
      relayState = j['relayState'] as String? ?? 'connected',
      landlordName = (j['landlord'] as Map?)?['name'] as String?,
      landlordPhone = (j['landlord'] as Map?)?['phone'] as String?,
      unitPrice = _d(j['unitPrice']) ?? 0,
      unitPriceB = _d(j['unitPriceB']) ?? 0,
      feeBearer = j['feeBearer'] as String? ?? 'tenant',
      deliveryMode = j['deliveryMode'] as String? ?? 'ota',
      dualSource = j['dualSource'] as bool? ?? false,
      sources = PowerSource.listFrom(j['sources']),
      power = ActivePower.from(j['power']),
      service = MeterService.from(j['service']);

  final String meterId;
  final String address;
  final String apartment;
  final String? firstName;
  final String? lastName;
  final String? email;
  final String phone;
  final double debt;
  final double debtRecoveryPercent;
  final String relayState;
  final String? landlordName;
  final String? landlordPhone;
  final double unitPrice;

  /// Price per kWh on the second source (dual-source meters).
  final double unitPriceB;
  final String feeBearer;

  /// 'ota' (tokens pushed over GPRS) or 'manual' (keyed into the meter remote).
  final String deliveryMode;

  /// True when the meter has the accessory metering a second power source.
  final bool dualSource;
  final List<PowerSource> sources;
  final ActivePower? power;
  final MeterService? service;

  bool get isManual => deliveryMode == 'manual';

  /// The second source, when the tenant can buy units for it.
  PowerSource? get prepaidSourceB {
    for (final s in sources) {
      if (s.key == 'b' && s.prepaid) return s;
    }
    return null;
  }

  String get displayName => (firstName?.isNotEmpty ?? false) ? firstName! : 'there';
  String get fullName => [firstName, lastName].where((s) => s != null && s.isNotEmpty).join(' ');
}

class BankAccount {
  BankAccount.fromJson(Map<String, dynamic> j)
    : bankName = j['bankName'] as String? ?? '',
      bankCode = j['bankCode'] as String? ?? '',
      accountNumber = j['accountNumber'] as String? ?? '',
      accountName = j['accountName'] as String? ?? '',
      verified = j['verified'] as bool? ?? false,
      settlementActive = j['settlementActive'] as bool? ?? false;

  final String bankName;
  final String bankCode;
  final String accountNumber;
  final String accountName;
  final bool verified;
  final bool settlementActive;
}

class Landlord {
  Landlord.fromJson(Map<String, dynamic> j)
    : id = j['id'] as int,
      fullName = j['fullName'] as String,
      firstName = j['firstName'] as String? ?? '',
      email = j['email'] as String,
      phone = j['phone'] as String,
      address = j['address'] as String?,
      bank = j['bank'] == null ? null : BankAccount.fromJson(Map<String, dynamic>.from(j['bank'] as Map)),
      unitPrice = _d(j['unitPrice']) ?? 0,
      unitPriceB = _d(j['unitPriceB']) ?? 0,
      feeBearer = j['feeBearer'] as String? ?? 'tenant',
      maxUnitPrice = _d((j['tariffLimits'] as Map?)?['max']) ?? 0,
      maxUnitPriceB = _d((j['tariffLimits'] as Map?)?['maxB']) ?? _d((j['tariffLimits'] as Map?)?['max']) ?? 0,
      baseCost = _d((j['tariffLimits'] as Map?)?['baseCost']) ?? 0,
      gprsFeeSinglePhase = _d((j['tariffLimits'] as Map?)?['gprsFeeSinglePhase']) ?? 0,
      gprsFeeThreePhase = _d((j['tariffLimits'] as Map?)?['gprsFeeThreePhase']) ?? 0,
      payoutSchedule = j['payoutSchedule'] as String? ?? 'daily',
      setupMissing = [
        for (final m in ((j['setup'] as Map?)?['missing'] as List? ?? const []))
          (m as Map)['key'].toString(),
      ];

  final int id;
  final String fullName;
  final String firstName;
  final String email;
  final String phone;
  final String? address;
  final BankAccount? bank;
  final double unitPrice;

  /// Price per kWh on the second power source of dual-source meters (0 = not set).
  final double unitPriceB;
  final String feeBearer;
  final double maxUnitPrice;

  /// Highest price allowed on the second power source (PO 2).
  final double maxUnitPriceB;
  final double baseCost;

  /// Monthly GPRS service charge per automatic-delivery meter.
  final double gprsFeeSinglePhase;
  final double gprsFeeThreePhase;

  /// How often earnings are paid out: daily | weekly | monthly.
  final String payoutSchedule;

  /// Setup steps still to do before meters can be added: address, unitPrice, payoutAccount.
  final List<String> setupMissing;
  bool get setupComplete => setupMissing.isEmpty;
}

class Meter {
  Meter.fromJson(Map<String, dynamic> j)
    : meterId = j['meterId'] as String,
      address = j['address'] as String? ?? '',
      apartment = j['apartment'] as String? ?? '',
      tenantFirstName = (j['tenant'] as Map?)?['firstName'] as String?,
      tenantLastName = (j['tenant'] as Map?)?['lastName'] as String?,
      tenantPhone = (j['tenant'] as Map?)?['phone'] as String? ?? '',
      tenantEmail = (j['tenant'] as Map?)?['email'] as String? ?? '',
      status = j['status'] as String,
      debt = _d(j['debt']) ?? 0,
      debtRecoveryPercent = _d(j['debtRecoveryPercent']) ?? 0,
      relayState = j['relayState'] as String? ?? 'connected',
      deliveryMode = j['deliveryMode'] as String? ?? 'ota',
      dualSource = j['dualSource'] as bool? ?? false,
      sources = PowerSource.listFrom(j['sources']),
      power = ActivePower.from(j['power']),
      kind = j['kind'] as String? ?? 'tenant',
      commonLabel = j['commonLabel'] as String?,
      service = MeterService.from(j['service']);

  final String meterId;
  final String address;
  final String apartment;
  final String? tenantFirstName;
  final String? tenantLastName;
  final String tenantPhone;

  /// Where the tenant's login codes go. Empty on meters added before email codes.
  final String tenantEmail;
  final String status;
  final double debt;
  final double debtRecoveryPercent;
  final String relayState;
  final String deliveryMode;
  final bool dualSource;
  final List<PowerSource> sources;
  final ActivePower? power;

  /// 'common' powers shared areas (no tenant); 'tenant' is a flat.
  final String kind;
  final String? commonLabel;
  bool get isCommon => kind == 'common';
  final MeterService? service;

  PowerSource get sourceA => sources.firstWhere((s) => s.key == 'a', orElse: () => const PowerSource(key: 'a', label: 'PO 1', prepaid: true));
  PowerSource get sourceB => sources.firstWhere((s) => s.key == 'b', orElse: () => const PowerSource(key: 'b', label: 'PO 2', prepaid: false));

  bool get isManual => deliveryMode == 'manual';
  bool get isOff => relayState.startsWith('disconnect');

  String get tenantName {
    final n = [tenantFirstName, tenantLastName].where((s) => s != null && s.isNotEmpty).join(' ');
    return n.isEmpty ? 'Tenant' : n;
  }

  String get label => apartment.isEmpty ? meterId : 'Apt $apartment · $meterId';
}

class LiveReading {
  LiveReading.fromJson(Map<String, dynamic> j)
    : mode = j['mode'] as String? ?? 'ota',
      online = j['online'] as bool? ?? false,
      lastSeen = j['lastSeen'] as String?,
      readingAt = j['readingAt'] as String?,
      volts = _d(j['volts']),
      amps = _d(j['amps']),
      kw = _d(j['kw']),
      alarms = [for (final a in (j['alarms'] as List? ?? const [])) a.toString()],
      relayState = j['relayState'] as String? ?? 'connected',
      power = ActivePower.from(j['power']);

  final String mode;
  final bool online;
  final String? lastSeen;
  final String? readingAt;
  final double? volts;
  final double? amps;
  final double? kw;

  /// Status flags the meter sends with its readings, e.g. "Terminal cover open".
  final List<String> alarms;
  final String relayState;

  /// The live power option on a two-option meter (null with one).
  final ActivePower? power;
}

class UsagePoint {
  UsagePoint(this.label, this.kwh);
  final String label;

  /// Null for periods that haven't started yet.
  final double? kwh;
}

/// One power source's share of a usage report (dual-source meters).
class UsageSource {
  UsageSource.fromJson(Map<String, dynamic> j)
    : key = j['key'] as String,
      label = j['label'] as String? ?? '',
      prepaid = j['prepaid'] as bool? ?? true,
      unitPrice = _d(j['unitPrice']) ?? 0,
      points = [
        for (final p in (j['points'] as List)) UsagePoint(p['label'] as String, (p['kwh'] as num?)?.toDouble()),
      ],
      totalKwh = _d(j['totalKwh']) ?? 0,
      totalCost = _d(j['totalCost']) ?? 0,
      avgUsageKwh = _d(j['avgUsageKwh']) ?? 0,
      avgCost = _d(j['avgCost']) ?? 0,
      avgUsageChangePct = _d(j['avgUsageChangePct']);

  final String key;
  final String label;
  final bool prepaid;
  final double unitPrice;
  final List<UsagePoint> points;
  final double totalKwh;
  final double totalCost;
  final double avgUsageKwh;
  final double avgCost;
  final double? avgUsageChangePct;
}

class UsageReport {
  UsageReport.fromJson(Map<String, dynamic> j)
    : period = j['period'] as String,
      source = j['source'] as String? ?? 'meter',
      purchasesCount = j['purchasesCount'] as int? ?? 0,
      label = j['label'] as String,
      points = (j['points'] as List)
          .map((p) => UsagePoint(p['label'] as String, (p['kwh'] as num?)?.toDouble()))
          .toList(),
      totalKwh = _d(j['totalKwh']) ?? 0,
      avgUsageKwh = _d(j['avgUsageKwh']) ?? 0,
      avgUsageChangePct = _d(j['avgUsageChangePct']),
      avgCost = _d(j['avgCost']) ?? 0,
      avgCostChangePct = _d(j['avgCostChangePct']),
      previousTotalKwh = _d(j['previousTotalKwh']) ?? 0,
      projectedNextKwh = _d(j['projectedNextKwh']) ?? 0,
      sources = [
        for (final s in (j['sources'] as List? ?? const [])) UsageSource.fromJson(Map<String, dynamic>.from(s as Map)),
      ],
      note = j['note'] as String? ?? '';

  final String period;

  /// Per-source breakdown on dual-source meters (empty otherwise). The top-level
  /// points and totals are the two sources added together.
  final List<UsageSource> sources;
  bool get isDual => sources.length == 2;

  /// 'meter' (consumption readings) or 'purchases' (manual-token meters).
  final String source;
  final int purchasesCount;
  final String label;
  final List<UsagePoint> points;

  bool get fromPurchases => source == 'purchases';
  final double totalKwh;
  final double avgUsageKwh;
  final double? avgUsageChangePct;
  final double avgCost;
  final double? avgCostChangePct;
  final double previousTotalKwh;
  final double projectedNextKwh;
  final String note;
}

class AppNotification {
  AppNotification.fromJson(Map<String, dynamic> j)
    : id = '${j['id']}',
      kind = j['kind'] as String? ?? '',
      title = j['title'] as String? ?? '',
      body = j['body'] as String? ?? '',
      details = j['details'] as String?,
      steps = (j['steps'] as List? ?? const []).map((s) => '$s').toList(),
      action = j['action'] as String?,
      read = j['read'] as bool? ?? true,
      createdAt = j['createdAt'] as String?;

  final String id;
  final String kind;
  final String title;
  final String body;

  /// Fuller description, shown when the notification is opened.
  final String? details;

  /// What to do next, in order.
  final List<String> steps;

  /// Screen to offer from the opened notification: home, tokens, usage, live, buy, support, meter.
  final String? action;
  final bool read;
  final String? createdAt;
}

class SupportTicket {
  SupportTicket.fromJson(Map<String, dynamic> j)
    : ticketRef = j['ticketRef'] as String,
      meterId = j['meterId'] as String,
      category = j['category'] as String,
      department = j['department'] as String,
      description = j['description'] as String? ?? '',
      status = j['status'] as String,
      createdAt = j['createdAt'] as String?;

  final String ticketRef;
  final String meterId;
  final String category;
  final String department;
  final String description;
  final String status;
  final String? createdAt;
}

/// Result of starting checkout.
class Checkout {
  Checkout.fromJson(Map<String, dynamic> j)
    : reference = j['reference'] as String,
      authorizationUrl = j['authorizationUrl'] as String,
      quote = j['quote'] == null ? null : Quote.fromJson(Map<String, dynamic>.from(j['quote'] as Map));

  final String reference;
  final String authorizationUrl;

  /// Null for a service-charge payment.
  final Quote? quote;
}

/// One day of a meter's power history.
class HistoryDay {
  HistoryDay.fromJson(Map<String, dynamic> j)
    : date = DateTime.parse(j['date'] as String),
      kwh = _d(j['kwh']) ?? 0,
      kwhB = _d(j['kwhB']) ?? 0,
      totalKwh = _d(j['totalKwh']) ?? 0,
      cost = _d(j['cost']) ?? 0,
      unitsBought = _d(j['unitsBought']) ?? 0,
      unitsBoughtB = _d(j['unitsBoughtB']) ?? 0,
      amountPaid = _d(j['amountPaid']) ?? 0,
      purchases = (j['purchases'] as num?)?.toInt() ?? 0;

  /// The calendar day (West Africa Time), at midnight.
  final DateTime date;
  final double kwh; // first source (PO 1)
  final double kwhB; // second source (PO 2)
  final double totalKwh;
  final double cost;
  final double unitsBought;
  final double unitsBoughtB;
  final double amountPaid;
  final int purchases;
}

/// Day-by-day history for a date range (History screen).
class UsageHistory {
  UsageHistory.fromJson(Map<String, dynamic> j)
    : from = DateTime.parse(j['from'] as String),
      to = DateTime.parse(j['to'] as String),
      isDual = j['dualSource'] as bool? ?? false,
      metered = j['metered'] as bool? ?? true,
      labelA = ((j['labels'] as Map?)?['a'] as String?) ?? 'PO 1',
      labelB = ((j['labels'] as Map?)?['b'] as String?) ?? 'PO 2',
      note = j['note'] as String?,
      days = [for (final d in (j['days'] as List? ?? const [])) HistoryDay.fromJson(Map<String, dynamic>.from(d as Map))],
      totals = HistoryDay.fromJson({'date': j['to'] ?? '2000-01-01', ...Map<String, dynamic>.from((j['totals'] as Map?) ?? const {})}),
      avgDailyKwh = _d((j['totals'] as Map?)?['avgDailyKwh']) ?? 0;

  final DateTime from;
  final DateTime to;
  final bool isDual;
  final bool metered;
  final String labelA;
  final String labelB;
  final String? note;

  /// Newest first.
  final List<HistoryDay> days;
  final HistoryDay totals;
  final double avgDailyKwh;
}
