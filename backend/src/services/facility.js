// Facility managers and common meters.
//
// A common meter powers shared areas (pool, security lights, lifts) and has no
// tenant. The owner picks the tenant meters it serves. Its collection plan is
// proposed by the facility manager (FM) and approved by the owner:
//   levy      (1) each tenant purchase on a served meter adds a per-kWh levy; the
//                 owner gets it with the power money and smeter immediately mints
//                 that much power on the common meter (nothing is held).
//   owner     (2) the owner (or FM) buys the common meter's tokens.
//   fm_charge (3) tenants of served meters owe the FM a monthly charge, paid on its
//                 own and settled to the FM's bank; the FM buys the tokens.
//   mixed     (4) below the occupancy threshold the owner pays; at or above it the
//                 levy applies.
import { z } from 'zod';
import { config } from '../config.js';
import { db, now, tx } from '../db.js';
import { geni } from '../geni/index.js';
import { koboToNaira, nairaToKobo } from '../util/http.js';
import { badRequest } from '../util/errors.js';
import { notify } from './notifications.js';
import { accrueOwnerShares, dueFor, ownerShares, payeeDto } from './properties.js';

export const PLAN_TYPES = ['levy', 'owner', 'fm_charge', 'mixed'];

export const PLAN_LABELS = {
  levy: 'Spread per kWh across tenants',
  owner: 'Owner pays',
  fm_charge: 'Facility manager service charge',
  mixed: 'Mixed: owner pays below an occupancy level',
};

/** A plan as sent by the app (naira). */
export const planSchema = z.object({
  type: z.enum(PLAN_TYPES),
  levyPerKwh: z.coerce.number().min(0).max(1000).optional(),           // naira per kWh (levy, mixed)
  fmMonthlyCharge: z.coerce.number().min(0).max(1_000_000).optional(),  // naira per flat per month (fm_charge)
  thresholdPercent: z.coerce.number().min(0).max(100).optional(),      // occupancy (mixed)
  // Several owners: the common meter's monthly power, split between them by flats (owner, mixed).
  ownerMonthly: z.coerce.number().min(0).max(100_000_000).optional(),
}).superRefine((p, ctx) => {
  if ((p.type === 'levy' || p.type === 'mixed') && !(p.levyPerKwh > 0)) {
    ctx.addIssue({ code: 'custom', path: ['levyPerKwh'], message: 'Set the levy per kWh' });
  }
  if (p.type === 'fm_charge' && !(p.fmMonthlyCharge > 0)) {
    ctx.addIssue({ code: 'custom', path: ['fmMonthlyCharge'], message: 'Set the monthly charge per flat' });
  }
  if (p.type === 'mixed' && p.thresholdPercent === undefined) {
    ctx.addIssue({ code: 'custom', path: ['thresholdPercent'], message: 'Set the occupancy level below which the owner pays' });
  }
});

/** Stored form (kobo). */
export function storePlan(p) {
  return JSON.stringify({
    type: p.type,
    levyPerKwhKobo: p.type === 'levy' || p.type === 'mixed' ? nairaToKobo(p.levyPerKwh) : 0,
    fmMonthlyKobo: p.type === 'fm_charge' ? nairaToKobo(p.fmMonthlyCharge) : 0,
    thresholdPercent: p.type === 'mixed' ? p.thresholdPercent : null,
    ownerMonthlyKobo: (p.type === 'owner' || p.type === 'mixed') && p.ownerMonthly > 0 ? nairaToKobo(p.ownerMonthly) : 0,
  });
}

export const readPlan = (json) => {
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
};

export const planDto = (plan) => (plan
  ? {
      type: plan.type,
      label: PLAN_LABELS[plan.type],
      levyPerKwh: koboToNaira(plan.levyPerKwhKobo ?? 0),
      fmMonthlyCharge: koboToNaira(plan.fmMonthlyKobo ?? 0),
      thresholdPercent: plan.thresholdPercent ?? null,
      ownerMonthly: koboToNaira(plan.ownerMonthlyKobo ?? 0),
    }
  : null);

/** Whether the owners pay for this common meter right now (owner plan, or mixed below its level). */
export async function ownersPay(common) {
  const plan = readPlan(common?.common_plan);
  if (plan?.type === 'owner') return true;
  if (plan?.type === 'mixed') return (await occupancy(common.id)).percent < (plan.thresholdPercent ?? 0);
  return false;
}

/**
 * Who receives a common meter's tokens: its facility manager, or (with none) the
 * property's owners, or the meter's owner.
 */
export async function notifyCommonToken(common, { units, token, delivery, why }) {
  const label = common.common_label || `meter ${common.meter_id}`;
  const shown = String(token ?? '').replace(/(\d{4})(?=\d)/g, '$1-');
  const msg = {
    kind: 'vended',
    title: delivery === 'manual' ? `Token for ${label}` : `Units on the way to ${label}`,
    body: `${Number(units).toFixed(2)} kWh${why ? ` ${why}` : ''}. ${delivery === 'ota_queued' ? `It is being sent to the meter; if it doesn't load, enter ${shown}.` : `Enter ${shown} on the meter.`}`,
  };
  const fm = common.facility_manager_id
    ? await db().get("SELECT id FROM facility_managers WHERE id = ? AND status != 'removed'", common.facility_manager_id)
    : null;
  if (fm) return notify({ recipientType: 'fm', recipientId: fm.id, ...msg });
  const owners = common.property_id
    ? await db().all("SELECT landlord_id FROM property_owners WHERE property_id = ? AND status = 'active'", common.property_id)
    : [];
  const ids = owners.length ? owners.map((o) => o.landlord_id) : [common.landlord_id];
  for (const id of ids) await notify({ recipientType: 'landlord', recipientId: id, ...msg });
}

// ---- Served meters and occupancy -------------------------------------------------

export async function servedMeters(commonMeterId) {
  return db().all(
    `SELECT m.* FROM common_served s JOIN meters m ON m.id = s.meter_id
     WHERE s.common_meter_id = ? AND m.status != 'removed' ORDER BY m.id`,
    commonMeterId,
  );
}

/** Flats served with an active tenant ÷ flats served. */
export async function occupancy(commonMeterId) {
  const rows = await servedMeters(commonMeterId);
  const occupied = rows.filter((m) => m.status === 'active').length;
  return { served: rows.length, occupied, percent: rows.length ? Math.round((occupied / rows.length) * 1000) / 10 : 0 };
}

/** The common meter (if any) that serves this tenant meter. */
export async function commonMeterFor(meter) {
  if (!meter || meter.kind === 'common') return null;
  return db().get(
    `SELECT c.* FROM common_served s JOIN meters c ON c.id = s.common_meter_id
     WHERE s.meter_id = ? AND c.status != 'removed' AND c.kind = 'common' ORDER BY c.id LIMIT 1`,
    meter.id,
  );
}

/**
 * The levy per kWh (kobo) a tenant purchase on this meter carries, and the common
 * meter it goes to. Zero when the plan isn't levy, or is mixed below its threshold.
 */
export async function levyFor(meter) {
  const common = await commonMeterFor(meter);
  const plan = readPlan(common?.common_plan);
  if (!plan || !(plan.levyPerKwhKobo > 0)) return { levyPerKwhKobo: 0, common: null };
  if (plan.type === 'levy') return { levyPerKwhKobo: plan.levyPerKwhKobo, common };
  if (plan.type === 'mixed') {
    const occ = await occupancy(common.id);
    return occ.percent >= (plan.thresholdPercent ?? 0)
      ? { levyPerKwhKobo: plan.levyPerKwhKobo, common }
      : { levyPerKwhKobo: 0, common: null };
  }
  return { levyPerKwhKobo: 0, common: null };
}

// ---- Minting the levy onto the common meter ------------------------------------------

/** After a tenant's token: mint the purchase's levy as power on the common meter. */
export async function vendCommonShare(purchase) {
  if (!(Number(purchase.common_levy_kobo) > 0) || !purchase.common_meter_id) return null;
  await db().run(
    `INSERT INTO common_vends (purchase_reference, common_meter_id, amount_kobo) VALUES (?, ?, ?)
     ON CONFLICT (purchase_reference) DO NOTHING`,
    purchase.reference, purchase.common_meter_id, purchase.common_levy_kobo,
  );
  return retryCommonVend(await db().get('SELECT * FROM common_vends WHERE purchase_reference = ?', purchase.reference));
}

export async function retryCommonVend(row) {
  if (!row || row.status !== 'pending') return row;
  const common = await db().get('SELECT * FROM meters WHERE meter_id = ?', row.common_meter_id);
  const client = geni();
  let minted;
  try {
    minted = await client.vendCredit({
      meterId: row.common_meter_id,
      amountNaira: koboToNaira(row.amount_kobo),
      serialNumber: `${row.purchase_reference}C`,
    });
  } catch (err) {
    await db().run('UPDATE common_vends SET failure_reason = ? WHERE id = ?', err.message, row.id);
    return db().get('SELECT * FROM common_vends WHERE id = ?', row.id);
  }
  let delivery = 'manual';
  let taskId = null;
  if (config.geni.pushTokensOta && common?.delivery_mode !== 'manual') {
    try {
      ({ taskId } = await client.pushToken({ customerId: common?.customer_id, meterId: row.common_meter_id, token: minted.token }));
      delivery = 'ota_queued';
    } catch (err) {
      console.error('[facility] common token push failed', row.purchase_reference, err.message);
    }
  }
  await db().run(
    `UPDATE common_vends SET status = 'vended', token = ?, units = ?, receipt_id = ?, delivery = ?, task_id = ?,
       failure_reason = NULL, vended_at = ? WHERE id = ? AND status = 'pending'`,
    minted.token, minted.units, minted.receiptId, delivery, taskId, now(), row.id,
  );
  if (common) {
    await notifyCommonToken(common, { units: minted.units, token: minted.token, delivery, why: 'from a tenant’s common-areas levy' })
      .catch((err) => console.error('[facility] levy token notice failed', err.message));
  }
  return db().get('SELECT * FROM common_vends WHERE id = ?', row.id);
}

/** Sweeper: retry levies whose common-meter token couldn't be minted yet. */
export async function retryPendingCommonVends() {
  const rows = await db().all("SELECT * FROM common_vends WHERE status = 'pending' ORDER BY id LIMIT 30");
  for (const r of rows) await retryCommonVend(r);
}

// ---- Plan 3: the FM's monthly charge -------------------------------------------------

const addMonth = (iso) => {
  const d = new Date(iso);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString();
};

/** The FM charge plan that applies to a tenant meter, if any. */
export async function fmChargeFor(meter) {
  const common = await commonMeterFor(meter);
  const plan = readPlan(common?.common_plan);
  if (plan?.type !== 'fm_charge' || !(plan.fmMonthlyKobo > 0) || !common.facility_manager_id) return null;
  const fm = await db().get("SELECT * FROM facility_managers WHERE id = ? AND status = 'active'", common.facility_manager_id);
  return fm ? { common, plan, fm } : null;
}

/** Bill each month that has started on an occupied, served meter. Returns the meter row. */
export async function accrueFmCharge(meter, nowTs = Date.now()) {
  if (!meter || meter.kind === 'common' || meter.status !== 'active') return meter;
  const charge = await fmChargeFor(meter);
  if (!charge) return meter;
  let until = meter.fm_billed_until ?? new Date(nowTs).toISOString();
  let added = 0;
  let months = 0;
  while (new Date(until).getTime() <= nowTs && months < 12) {
    added += charge.plan.fmMonthlyKobo;
    until = addMonth(until);
    months += 1;
  }
  if (!meter.fm_billed_until) {
    // First month starts now.
    added = charge.plan.fmMonthlyKobo;
    until = addMonth(new Date(nowTs).toISOString());
  }
  if (!added) return meter;
  const r = await db().run(
    `UPDATE meters SET fm_due_kobo = fm_due_kobo + ?, fm_billed_until = ?
     WHERE id = ? AND fm_billed_until IS NOT DISTINCT FROM ?`,
    added, until, meter.id, meter.fm_billed_until ?? null,
  );
  if (r.changes === 1) {
    await notify({
      recipientType: 'tenant', recipientId: meter.meter_id, kind: 'service',
      title: 'Facility charge due',
      body: `₦${koboToNaira(added).toLocaleString('en-NG')} facility charge for the common areas (${charge.common.common_label || 'shared areas'}) is due. Pay it from Home.`,
    });
  }
  return db().get('SELECT * FROM meters WHERE id = ?', meter.id);
}

export async function accrueAllFmCharges() {
  const rows = await db().all(
    `SELECT m.* FROM meters m JOIN common_served s ON s.meter_id = m.id
     JOIN meters c ON c.id = s.common_meter_id
     WHERE m.status = 'active' AND c.common_plan LIKE '%"fm_charge"%'
       AND (m.fm_billed_until IS NULL OR m.fm_billed_until <= ?) LIMIT 200`,
    new Date().toISOString(),
  );
  for (const m of rows) await accrueFmCharge(m);
}

/** Sweeper: bill owners their monthly shares of common meters in shared properties. */
export async function accrueAllOwnerShares() {
  const rows = await db().all(
    `SELECT * FROM meters WHERE kind = 'common' AND status != 'removed' AND property_id IS NOT NULL
       AND common_plan LIKE '%ownerMonthlyKobo%' AND (owner_billed_until IS NULL OR owner_billed_until <= ?) LIMIT 100`,
    new Date().toISOString(),
  );
  for (const c of rows) await accrueOwnerShares(c, ownersPay);
}

/** A paid FM charge: clear what it covered and tell the tenant and the FM. */
export async function applyFmChargePayment(p) {
  await db().run('UPDATE meters SET fm_due_kobo = GREATEST(0, fm_due_kobo - ?) WHERE meter_id = ?', p.amount_kobo, p.meter_id);
  await notify({
    recipientType: 'tenant', recipientId: p.meter_id, kind: 'service',
    title: 'Facility charge paid',
    body: `Thanks, ₦${koboToNaira(p.amount_kobo).toLocaleString('en-NG')} facility charge received.`,
  });
  if (p.fm_id) {
    await notify({
      recipientType: 'fm', recipientId: p.fm_id, kind: 'payment',
      title: `₦${koboToNaira(p.amount_kobo).toLocaleString('en-NG')} coming to you`,
      body: `The tenant on meter ${p.meter_id} paid their facility charge. It will be paid into your payout account.`,
    });
  }
}

// ---- Plans: set by the owner, proposed by the FM ------------------------------------

export async function setPlan(common, plan, { by }) {
  await db().run(
    'UPDATE meters SET common_plan = ?, common_plan_proposed = NULL, common_plan_proposed_at = NULL WHERE id = ?',
    storePlan(plan), common.id,
  );
  if (common.facility_manager_id && by === 'owner') {
    await notify({
      recipientType: 'fm', recipientId: common.facility_manager_id, kind: 'meter',
      title: 'Common meter plan updated',
      body: `The owner set the collection plan for ${common.common_label || `meter ${common.meter_id}`}: ${PLAN_LABELS[plan.type]}.`,
    });
  }
}

export async function proposePlan(common, plan, fm) {
  await db().run(
    'UPDATE meters SET common_plan_proposed = ?, common_plan_proposed_at = ? WHERE id = ?',
    storePlan(plan), now(), common.id,
  );
  await notify({
    recipientType: 'landlord', recipientId: common.landlord_id, kind: 'meter',
    title: 'Approve a common meter plan',
    body: `${fm.full_name} proposed "${PLAN_LABELS[plan.type]}" for ${common.common_label || `meter ${common.meter_id}`}. Approve or reject it on the meter's page.`,
  });
}

export async function decideProposal(common, approve) {
  if (!common.common_plan_proposed) throw badRequest('There is no plan waiting for approval');
  await tx(async () => {
    await db().run(
      `UPDATE meters SET common_plan = CASE WHEN ? THEN common_plan_proposed ELSE common_plan END,
         common_plan_proposed = NULL, common_plan_proposed_at = NULL WHERE id = ?`,
      approve, common.id,
    );
  });
  if (common.facility_manager_id) {
    const plan = readPlan(common.common_plan_proposed);
    await notify({
      recipientType: 'fm', recipientId: common.facility_manager_id, kind: 'meter',
      title: approve ? 'Plan approved' : 'Plan not approved',
      body: `The owner ${approve ? 'approved' : 'rejected'} "${PLAN_LABELS[plan?.type] ?? 'the plan'}" for ${common.common_label || `meter ${common.meter_id}`}.`,
    });
  }
}

/** Everything about a common meter for the owner's and FM's screens. */
export async function commonDto(common) {
  const [served, occ, fm, vends, property] = await Promise.all([
    servedMeters(common.id),
    occupancy(common.id),
    common.facility_manager_id ? db().get('SELECT id, full_name FROM facility_managers WHERE id = ?', common.facility_manager_id) : null,
    db().get(
      `SELECT COUNT(*) AS n, COALESCE(SUM(amount_kobo), 0) AS kobo, COALESCE(SUM(units), 0) AS units FROM common_vends
       WHERE common_meter_id = ? AND status = 'vended' AND vended_at >= ?`,
      common.meter_id, new Date(Date.now() - 30 * 86400000).toISOString(),
    ),
    common.property_id ? db().get('SELECT * FROM properties WHERE id = ?', common.property_id) : null,
  ]);
  const plan = readPlan(common.common_plan);
  const levyActive = plan?.type === 'levy' || (plan?.type === 'mixed' && occ.percent >= (plan.thresholdPercent ?? 0));
  return {
    label: common.common_label || 'Common areas',
    servedMeters: served.map((m) => ({ meterId: m.meter_id, apartment: m.apartment, occupied: m.status === 'active' })),
    occupancy: occ,
    facilityManager: fm ? { id: fm.id, fullName: fm.full_name } : null,
    plan: planDto(plan),
    proposedPlan: planDto(readPlan(common.common_plan_proposed)),
    proposedAt: common.common_plan_proposed_at ?? null,
    // Which way the common meter is being paid for right now.
    paidBy: !plan ? 'not set' : plan.type === 'fm_charge' ? 'facility manager' : plan.type === 'owner' || !levyActive ? 'owner' : 'tenants (levy)',
    last30Days: { levyTopUps: Number(vends.n), amount: koboToNaira(vends.kobo), units: Math.round(Number(vends.units) * 100) / 100 },
    property: property ? { id: property.id, name: property.name } : null,
    // A property's common meter belongs to all its owners; its money goes where the main owner chose.
    payee: property ? await payeeDto(property) : null,
    // Several owners paying a monthly amount: each one's share and what they still owe.
    ownerShares: property && plan?.ownerMonthlyKobo > 0
      ? await Promise.all((await ownerShares(common, plan.ownerMonthlyKobo)).map(async (x) => {
          const l = await db().get('SELECT full_name FROM landlords WHERE id = ?', x.landlordId);
          return { landlordId: x.landlordId, owner: l?.full_name ?? '', flats: x.flats, monthly: koboToNaira(x.kobo), due: koboToNaira(await dueFor(common.id, x.landlordId)) };
        }))
      : [],
  };
}

/** What a tenant sees: the common meter that serves them, its levy, and any FM charge due. */
export async function tenantFacility(meter) {
  const common = await commonMeterFor(meter);
  if (!common) return null;
  const plan = readPlan(common.common_plan);
  const levy = await levyFor(meter);
  return {
    commonLabel: common.common_label || 'Common areas',
    plan: plan ? { type: plan.type, label: PLAN_LABELS[plan.type] } : null,
    levyPerKwh: koboToNaira(levy.levyPerKwhKobo),
    fmChargeMonthly: plan?.type === 'fm_charge' ? koboToNaira(plan.fmMonthlyKobo) : 0,
    fmChargeDue: koboToNaira(meter.fm_due_kobo ?? 0),
  };
}

/** Replace the tenant meters a common meter serves (they must be the owner's tenant meters). */
export async function setServedMeters(common, meterIds) {
  const ids = [...new Set(meterIds.map(String))];
  // In a property the common meter can serve any owner's flats there; otherwise the owner's own.
  const scope = common.property_id ? 'property_id = ?' : 'landlord_id = ?';
  const rows = ids.length
    ? await db().all(
        `SELECT id, meter_id FROM meters WHERE ${scope} AND kind = 'tenant' AND status != 'removed'
         AND meter_id IN (${ids.map(() => '?').join(',')})`,
        common.property_id ?? common.landlord_id, ...ids,
      )
    : [];
  const unknown = ids.filter((id) => !rows.some((r) => r.meter_id === id));
  if (unknown.length) {
    throw badRequest(common.property_id
      ? `These flats aren't in this property: ${unknown.join(', ')}`
      : `These aren't your tenant meters: ${unknown.join(', ')}`);
  }
  await tx(async () => {
    await db().run('DELETE FROM common_served WHERE common_meter_id = ?', common.id);
    for (const r of rows) {
      await db().run('INSERT INTO common_served (common_meter_id, meter_id) VALUES (?, ?)', common.id, r.id);
    }
  });
}
