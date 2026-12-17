import { activePower } from '../services/meter-events.js';
import { serviceDto } from '../services/service-charge.js';
import { tariffNow } from '../services/settings.js';
import { koboToNaira } from '../util/http.js';
import { maskPhone } from '../util/phone.js';

// What an owner must set up before adding meters: tenants' power money settles
// to their payout account (Paystack subaccount), so without one it would land in
// the company account.
const SETUP_STEPS = [
  { key: 'address', label: 'your address', done: (l) => Boolean(l.address?.trim()) },
  { key: 'unitPrice', label: 'your price per kWh', done: (l) => Number(l.unit_price_kobo) > 0 },
  { key: 'payoutAccount', label: 'a verified payout bank account', done: (l) => Boolean(l.bank_verified_at && l.settlement_ref) },
];

export function ownerSetup(l) {
  const missing = SETUP_STEPS.filter((s) => !s.done(l)).map(({ key, label }) => ({ key, label }));
  return { complete: missing.length === 0, missing };
}

export function landlordDto(l) {
  return {
    id: l.id,
    fullName: l.full_name,
    firstName: l.full_name.split(/\s+/)[0],
    email: l.email,
    phone: l.phone,
    address: l.address,
    bank: l.account_number
      ? {
          bankName: l.bank_name,
          bankCode: l.bank_code,
          accountNumber: l.account_number,
          accountName: l.account_name,
          verified: Boolean(l.bank_verified_at),
          settlementActive: Boolean(l.settlement_ref),
        }
      : null,
    unitPrice: koboToNaira(l.unit_price_kobo),
    unitPriceB: koboToNaira(l.unit_price_b_kobo ?? 0), // second power source (dual-source meters)
    feeBearer: l.fee_bearer,
    payoutSchedule: l.payout_schedule ?? 'daily',
    setup: ownerSetup(l),
    deletedAt: l.deleted_at ?? null, // deactivated by the owner (Delete account)
    tariffLimits: {
      max: tariffNow().maxUnitPriceNaira,
      maxB: tariffNow().maxUnitPriceBNaira, // second power source (PO 2)
      baseCost: tariffNow().baseUnitCostNaira,
      // Monthly GPRS service charge per automatic-delivery meter.
      gprsFeeSinglePhase: tariffNow().gprsFeeSinglePhaseNaira,
      gprsFeeThreePhase: tariffNow().gprsFeeThreePhaseNaira,
    },
  };
}

/** The power sources a meter measures: one, or two with the dual-source accessory. */
export function sourcesDto(m) {
  const dual = Boolean(m.dual_source);
  return {
    dualSource: dual,
    sources: dual
      ? [
          { key: 'a', label: m.source_a_label || 'PO 1', prepaid: true },
          { key: 'b', label: m.source_b_label || 'PO 2', prepaid: Boolean(m.source_b_prepaid) },
        ]
      : [{ key: 'a', label: m.source_a_label || 'PO 1', prepaid: true }],
    // Which power option is live, from the meter's automatic switch events.
    power: activePower(m),
  };
}

export function meterDto(m) {
  return {
    meterId: m.meter_id,
    kind: m.kind ?? 'tenant', // 'common' powers shared areas and has no tenant
    commonLabel: m.common_label ?? null,
    facilityManagerId: m.facility_manager_id ?? null,
    address: m.address,
    apartment: m.apartment,
    tenant: {
      firstName: m.tenant_first_name,
      lastName: m.tenant_last_name,
      email: m.tenant_email,
      phone: m.tenant_phone,
    },
    status: m.status,
    acceptedAt: m.accepted_at,
    debt: koboToNaira(m.debt_kobo),
    debtRecoveryPercent: m.debt_recovery_percent,
    relayState: m.relay_state,
    deliveryMode: m.delivery_mode,
    ...sourcesDto(m),
    service: serviceDto(m, { forOwner: true }),
    createdAt: m.created_at,
  };
}

export function tenantDto(m, landlord) {
  return {
    meterId: m.meter_id,
    address: m.address,
    apartment: m.apartment,
    firstName: m.tenant_first_name,
    lastName: m.tenant_last_name,
    email: m.tenant_email,
    phone: m.tenant_phone,
    phoneMasked: maskPhone(m.tenant_phone),
    debt: koboToNaira(m.debt_kobo),
    debtRecoveryPercent: m.debt_recovery_percent,
    relayState: m.relay_state,
    deliveryMode: m.delivery_mode,
    ...sourcesDto(m),
    service: serviceDto(m),
    landlord: landlord
      ? { name: landlord.full_name, phone: landlord.phone }
      : null,
    unitPrice: landlord ? koboToNaira(landlord.unit_price_kobo) : 0,
    unitPriceB: landlord ? koboToNaira(landlord.unit_price_b_kobo ?? 0) : 0,
    feeBearer: landlord?.fee_bearer ?? 'tenant',
  };
}
