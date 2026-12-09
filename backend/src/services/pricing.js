// Pure pricing maths for a purchase. All amounts in kobo.
//
//   amount  = value the buyer picked
//   debt    = landlord debt recovery (percent of amount, capped at outstanding)
//   energy  = amount - debt → vended as units at the landlord's price per kWh
//   base    = units × base utility cost  (for reporting: the owner pays the utility)
//   markup  = energy - base              (owner's margin over that cost)
//   fee     = gateway fee, borne by tenant (added on top) or landlord (deducted)
//
//   service = GPRS service charge (see services/service-charge.js): added on
//             top for the tenant, or taken from the owner's share
//
// All the power money goes to the owner: they settle energy + debt (- fee when
// they bear it, - their service charge). The platform keeps only the service
// charge (+ the gateway fee when the tenant bears it).
import { config } from '../config.js';
import { badRequest, conflict } from '../util/errors.js';

/** Payment processing fee: a percentage of the payment, capped. */
export function gatewayFee(kobo, p = config.payments) {
  return Math.min(p.feeCapKobo, Math.round((kobo * p.feePercent) / 100));
}

/** Smallest total whose fee-net covers `amount`. */
export function grossUp(amount, p = config.payments) {
  let total = amount;
  for (let i = 0; i < 8; i++) {
    const next = amount + gatewayFee(total, p);
    if (next === total) break;
    total = next;
  }
  while (total - gatewayFee(total, p) < amount) total += 1;
  return total;
}

/**
 * Service charge on a purchase of `units`.
 * service: { payer, tenantDueKobo, ownerDueKobo, monthlyFeeKobo, dailyKwh, perPurchase }:
 * each party's unpaid balance is collected from them whatever the current payer;
 * perPurchase is false when no ahead-billing applies (a manual meter).
 */
export function serviceCharge(units, service) {
  if (!service) return { tenantKobo: 0, ownerDueKobo: 0, days: 0 };
  let tenantKobo = service.tenantDueKobo ?? 0;
  let days = 0;
  if (service.payer === 'tenant_per_purchase' && service.perPurchase && service.dailyKwh > 0 && units > 0) {
    days = Math.min(365, Math.round((units / service.dailyKwh) * 10) / 10);
    tenantKobo += Math.round((service.monthlyFeeKobo * days) / 30);
  }
  return { tenantKobo, ownerDueKobo: service.ownerDueKobo ?? 0, days };
}

export function quote({ amountKobo, unitPriceKobo, baseCostKobo, feeBearer, debtKobo = 0, debtPercent = 0, service, levyPerKwhKobo = 0 }, p = config.payments) {
  if (!unitPriceKobo || unitPriceKobo <= 0) throw conflict('Your landlord has not set a unit price yet');
  if (amountKobo < p.minPurchaseKobo) throw badRequest(`Minimum purchase is ₦${p.minPurchaseKobo / 100}`);
  if (amountKobo > p.maxPurchaseKobo) throw badRequest(`Maximum purchase is ₦${(p.maxPurchaseKobo / 100).toLocaleString('en-NG')}`);

  const debt = Math.max(0, Math.min(debtKobo, Math.floor((amountKobo * debtPercent) / 100)));
  const energy = amountKobo - debt;
  const units = Math.floor((energy / unitPriceKobo) * 100) / 100;
  const base = Math.round(units * baseCostKobo);
  const markup = energy - base;
  const svc = serviceCharge(units, service);
  // Common-area levy (facility plans 1 and 4): per kWh bought, paid on top, and it
  // goes to the owner, who pays for the common meter's power.
  const levy = Math.round(units * Math.max(0, levyPerKwhKobo));
  const charged = amountKobo + svc.tenantKobo + levy; // service and levy are paid on top of the amount

  let total;
  let fee;
  let landlordNet;
  let platformShare;
  if (feeBearer === 'landlord') {
    total = charged;
    fee = gatewayFee(total, p);
    landlordNet = energy + debt - fee;
    platformShare = svc.tenantKobo; // subaccount bears the gateway fee
  } else {
    total = grossUp(charged, p);
    fee = total - charged;
    landlordNet = energy + debt;
    platformShare = svc.tenantKobo + fee; // main account bears the gateway fee
  }
  if (landlordNet < 0) {
    throw conflict('This purchase cannot be processed at the current unit price. Please contact your landlord.');
  }
  // An owner-paid service charge comes out of what's left of their share; any
  // remainder stays due for the next purchase.
  landlordNet += levy;
  const ownerService = Math.min(svc.ownerDueKobo, landlordNet);
  landlordNet -= ownerService;
  platformShare += ownerService;
  return {
    amountKobo,
    debtKobo: debt,
    energyKobo: energy,
    units,
    baseKobo: base,
    markupKobo: markup,
    feeKobo: fee,
    feeBearer: feeBearer === 'landlord' ? 'landlord' : 'tenant',
    serviceKobo: svc.tenantKobo + ownerService,
    serviceTenantKobo: svc.tenantKobo,
    serviceOwnerKobo: ownerService,
    serviceDays: svc.days,
    commonLevyKobo: levy,
    servicePayer: service?.payer ?? null,
    totalKobo: total,
    landlordNetKobo: landlordNet,
    platformShareKobo: platformShare,
  };
}
