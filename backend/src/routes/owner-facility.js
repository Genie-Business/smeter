// Property owner: facility managers and common meters (mounted under /v1/landlord).
//
// In a property with several owners these are the property's shared parts: the
// manager proposes changes and they take effect once owners holding more than half
// of the flats approve (see services/properties.js). Without a property, or in a
// property with one owner, changes apply at once.
import { Router } from 'express';
import { z } from 'zod';
import { db, now } from '../db.js';
import { asUpstream } from '../geni/client.js';
import { geni } from '../geni/index.js';
import { issueOtp, otpEcho } from '../auth/otp.js';
import { fmInviteEmail, maskEmail, sendEmail } from '../providers/email.js';
import {
  PLAN_LABELS, commonDto, decideProposal, planSchema, setPlan, setServedMeters,
} from '../services/facility.js';
import { syncTariff } from '../services/head-end-tariffs.js';
import { notify } from '../services/notifications.js';
import {
  changeDto, managedProperty, onChangeRejected, proposeChange, registerAction, vote,
} from '../services/properties.js';
import { badRequest, conflict, notFound } from '../util/errors.js';
import { parse } from '../util/http.js';
import { normalizePhone } from '../util/phone.js';
import { meterDto } from './dto.js';

export const ownerFacilityRoutes = Router();

const INVITE_DAYS = 7;

export const fmDto = (fm) => ({
  id: fm.id,
  fullName: fm.full_name,
  email: fm.email,
  phone: fm.phone,
  status: fm.status, // invited | active
  propertyId: fm.property_id ?? null,
  payoutAccount: fm.settlement_ref ? { bankName: fm.bank_name, accountEnding: String(fm.account_number ?? '').slice(-4) } : null,
  createdAt: fm.created_at,
});

async function ownedFm(landlord, id) {
  const fm = await db().get("SELECT * FROM facility_managers WHERE id = ? AND landlord_id = ? AND status != 'removed'", Number(id), landlord.id);
  if (!fm) throw notFound('Facility manager not found');
  return fm;
}

export async function sendInvite(landlord, fm) {
  const code = await issueOtp({ purpose: 'fm_setup', subject: `fm:${fm.id}`, ttlMinutes: INVITE_DAYS * 24 * 60 });
  await sendEmail(fmInviteEmail({ to: fm.email, ownerName: landlord.full_name, fmName: fm.full_name.split(/\s+/)[0], code, days: INVITE_DAYS }));
  return code;
}

async function ownedCommon(landlord, meterId) {
  const m = await db().get(
    "SELECT * FROM meters WHERE meter_id = ? AND landlord_id = ? AND kind = 'common' AND status != 'removed'",
    String(meterId), landlord.id,
  );
  if (!m) throw notFound('Common meter not found');
  return m;
}

export const commonOut = async (m) => ({ ...meterDto(m), common: await commonDto(m) });
const reloadMeter = (id) => db().get('SELECT * FROM meters WHERE id = ?', id);

/**
 * Run a change to shared parts: straight away without a property, otherwise as a
 * proposal (applied at once if the manager alone holds the flats' majority).
 * Sends the action's result, or 202 with the pending change.
 */
async function runChange(req, res, { propertyId, action, payload, summary, status = 200, send }) {
  if (!propertyId) {
    const result = await actions[action](payload, { manager: req.landlord, property: null });
    return res.status(status).json(await send(result));
  }
  const property = await managedProperty(req.landlord, propertyId);
  const { change, result } = await proposeChange({
    property, action, payload, summary, proposedBy: { type: 'landlord', id: req.landlord.id },
  });
  if (change.status === 'approved') return res.status(status).json(await send(result));
  return res.status(202).json({ pending: true, change: await changeDto(change, req.landlord) });
}

// ---- What each change does --------------------------------------------------------------

const fmBody = z.object({
  fullName: z.string().trim().min(2, 'Enter their full name').max(120),
  email: z.string().trim().toLowerCase().email('Enter their email address'),
  phone: z.string(),
  propertyId: z.coerce.number().int().positive().optional(),
});

const commonBody = z.object({
  meterId: z.string().trim().regex(/^\d{6,20}$/, 'Enter the serial number printed on the meter'),
  address: z.string().trim().min(3, 'Enter the property address').max(240),
  label: z.string().trim().min(2, 'Say what it powers, e.g. Pool, security lights, lifts').max(80),
  servedMeterIds: z.array(z.string().trim()).max(500).optional().default([]),
  facilityManagerId: z.coerce.number().int().positive().nullable().optional(),
  deliveryMode: z.enum(['ota', 'manual']).optional().default('ota'),
  plan: planSchema.optional(),
  propertyId: z.coerce.number().int().positive().optional(),
});

const updateBody = z.object({
  label: z.string().trim().min(2).max(80).optional(),
  servedMeterIds: z.array(z.string().trim()).max(500).optional(),
  facilityManagerId: z.coerce.number().int().positive().nullable().optional(),
});

async function checkFm(manager, id, propertyId) {
  if (!id) return;
  const fm = await ownedFm(manager, id);
  if (propertyId && fm.property_id && fm.property_id !== propertyId) throw badRequest('That facility manager works for another property');
}

const actions = {
  async invite_fm(body, { manager, property }) {
    if (await db().get("SELECT id FROM facility_managers WHERE email = ? AND status != 'removed'", body.email)) {
      throw conflict('That email is already a facility manager on smeter');
    }
    const fm = await db().get(
      'INSERT INTO facility_managers (landlord_id, full_name, email, phone, property_id) VALUES (?, ?, ?, ?, ?) RETURNING *',
      manager.id, body.fullName, body.email, body.phone, property?.id ?? null,
    );
    const code = await sendInvite(manager, fm);
    return { fm, code };
  },

  async remove_fm({ fmId }, { manager }) {
    const fm = await ownedFm(manager, fmId);
    await db().run("UPDATE facility_managers SET status = 'removed', removed_at = ? WHERE id = ?", now(), fm.id);
    await db().run('UPDATE meters SET facility_manager_id = NULL WHERE facility_manager_id = ?', fm.id);
    return { ok: true };
  },

  async add_common_meter(body, { manager, property }) {
    if (!(manager.bank_verified_at && manager.settlement_ref)) {
      throw conflict('Add and verify your payout bank account before adding meters.');
    }
    await checkFm(manager, body.facilityManagerId, property?.id);
    const existing = await db().get('SELECT * FROM meters WHERE meter_id = ?', body.meterId);
    if (existing && existing.status !== 'removed') {
      throw conflict(existing.landlord_id === manager.id ? 'You have already added this meter' : 'This meter is already assigned to another property owner');
    }
    // Same head-end binding as a tenant meter: the owner's tariff, a smeter customer.
    const client = geni();
    let customerId = `SMC${body.meterId}`;
    let info;
    try {
      info = await client.getMeter(body.meterId);
      if (!info) throw badRequest("We couldn't find that meter serial number. Check the number on the meter.");
      const tariffId = await syncTariff(manager);
      const account = await client.getAccount(body.meterId);
      if (!account) {
        await client.upsertCustomer({ customerId, customerName: `Common: ${body.label}`.slice(0, 60), phone: manager.phone, address: body.address });
      }
      customerId = await client.bindAccount({ customerId, meterId: body.meterId, region: body.address.slice(0, 60), tariffId }, account);
    } catch (err) {
      throw asUpstream(err);
    }
    const values = [
      manager.id, body.address, info.phaseType ?? (info.isThreePhase ? 1 : 0), customerId, body.deliveryMode,
      body.label, body.facilityManagerId ?? null, property?.id ?? null, now(), now(),
    ];
    // Common meters have no tenant, are active at once, and the owner pays their GPRS charge.
    if (existing) {
      const r = await db().run(
        `UPDATE meters SET landlord_id = ?, address = ?, apartment = '', tenant_first_name = NULL, tenant_last_name = NULL,
           tenant_phone = '', tenant_email = NULL, is_three_phase = ?, customer_id = ?, delivery_mode = ?, debt_kobo = 0,
           debt_recovery_percent = 0, service_payer = 'owner', status = 'active', accepted_at = NULL, relay_state = 'connected',
           relay_task_id = NULL, service_due_kobo = 0, service_owner_due_kobo = 0, service_billed_until = NULL,
           kind = 'common', common_label = ?, facility_manager_id = ?, property_id = ?, common_plan = NULL, common_plan_proposed = NULL,
           owner_billed_until = NULL, tenancy_started_at = ?, head_end_checked_at = ?, dual_source = false
         WHERE meter_id = ? AND status = 'removed'`,
        ...values, body.meterId,
      );
      if (r.changes !== 1) throw conflict('This meter is already assigned');
    } else {
      await db().run(
        `INSERT INTO meters (landlord_id, address, apartment, tenant_phone, is_three_phase, customer_id, delivery_mode,
           service_payer, status, kind, common_label, facility_manager_id, property_id, tenancy_started_at, head_end_checked_at, meter_id)
         VALUES (?, ?, '', '', ?, ?, ?, 'owner', 'active', 'common', ?, ?, ?, ?, ?, ?)`,
        ...values, body.meterId,
      );
    }
    let meter = await db().get('SELECT * FROM meters WHERE meter_id = ?', body.meterId);
    await setServedMeters(meter, body.servedMeterIds);
    if (body.plan) await setPlan(meter, planSchema.parse(body.plan), { by: 'owner' });
    meter = await reloadMeter(meter.id);
    if (meter.facility_manager_id) {
      await notify({
        recipientType: 'fm', recipientId: meter.facility_manager_id, kind: 'meter',
        title: 'New common meter',
        body: `${property ? property.name : manager.full_name} made you responsible for ${body.label} (meter ${body.meterId}).`,
      });
    }
    return meter;
  },

  async update_common_meter({ meterId, body }, { manager, property }) {
    const meter = await ownedCommon(manager, meterId);
    await checkFm(manager, body.facilityManagerId, property?.id);
    await db().run(
      `UPDATE meters SET common_label = COALESCE(?, common_label),
         facility_manager_id = CASE WHEN ? THEN ? ELSE facility_manager_id END WHERE id = ?`,
      body.label ?? null, body.facilityManagerId !== undefined, body.facilityManagerId ?? null, meter.id,
    );
    if (body.servedMeterIds) await setServedMeters(meter, body.servedMeterIds);
    if (body.facilityManagerId && body.facilityManagerId !== meter.facility_manager_id) {
      await notify({
        recipientType: 'fm', recipientId: body.facilityManagerId, kind: 'meter',
        title: 'New common meter',
        body: `${property ? property.name : manager.full_name} made you responsible for ${body.label ?? meter.common_label ?? 'a common meter'} (meter ${meter.meter_id}).`,
      });
    }
    return reloadMeter(meter.id);
  },

  // `plan` is in naira (as the app sends it). `fromFm` marks an FM proposal that's being approved.
  async set_plan({ meterId, plan, fromFm }, { manager }) {
    const meter = await ownedCommon(manager, meterId);
    await setPlan(meter, planSchema.parse(plan), { by: fromFm ? 'fm' : 'owner' });
    return reloadMeter(meter.id);
  },
};

for (const [name, fn] of Object.entries(actions)) registerAction(name, fn);

// A rejected FM plan proposal stops showing as "waiting" on the meter.
onChangeRejected(async (change) => {
  if (change.action !== 'set_plan' || !String(change.proposed_by).startsWith('fm:')) return;
  const { meterId } = JSON.parse(change.payload);
  await db().run("UPDATE meters SET common_plan_proposed = NULL, common_plan_proposed_at = NULL WHERE meter_id = ? AND kind = 'common'", meterId);
});

export const planSummary = (meter, plan) => `Collection plan for ${meter.common_label || `meter ${meter.meter_id}`}: ${PLAN_LABELS[plan.type]}`;

// ---- Facility managers -----------------------------------------------------------------

ownerFacilityRoutes.get('/facility-managers', async (req, res) => {
  const rows = await db().all("SELECT * FROM facility_managers WHERE landlord_id = ? AND status != 'removed' ORDER BY id", req.landlord.id);
  res.json({ facilityManagers: rows.map(fmDto) });
});

ownerFacilityRoutes.post('/facility-managers', async (req, res) => {
  const body = parse(fmBody, req.body);
  const phone = normalizePhone(body.phone);
  if (!phone) throw badRequest('Enter their phone number', { phone: 'Invalid phone number' });
  if (await db().get("SELECT id FROM facility_managers WHERE email = ? AND status != 'removed'", body.email)) {
    throw conflict('That email is already a facility manager on smeter');
  }
  await runChange(req, res, {
    propertyId: body.propertyId,
    action: 'invite_fm',
    payload: { fullName: body.fullName, email: body.email, phone },
    summary: `Appoint ${body.fullName} (${body.email}) as facility manager`,
    status: 201,
    send: ({ fm, code }) => ({ facilityManager: fmDto(fm), sentTo: maskEmail(fm.email), ...otpEcho(code) }),
  });
});

// A new setup code (also how a facility manager who forgot their password gets back in).
ownerFacilityRoutes.post('/facility-managers/:id/resend', async (req, res) => {
  const fm = await ownedFm(req.landlord, req.params.id);
  const code = await sendInvite(req.landlord, fm);
  res.json({ sentTo: maskEmail(fm.email), ...otpEcho(code) });
});

ownerFacilityRoutes.delete('/facility-managers/:id', async (req, res) => {
  const fm = await ownedFm(req.landlord, req.params.id);
  await runChange(req, res, {
    propertyId: fm.property_id,
    action: 'remove_fm',
    payload: { fmId: fm.id },
    summary: `Remove ${fm.full_name} as facility manager`,
    send: () => ({ ok: true }),
  });
});

// ---- Common meters ----------------------------------------------------------------------

ownerFacilityRoutes.get('/common-meters', async (req, res) => {
  const rows = await db().all("SELECT * FROM meters WHERE landlord_id = ? AND kind = 'common' AND status != 'removed' ORDER BY id", req.landlord.id);
  res.json({ commonMeters: await Promise.all(rows.map(commonOut)) });
});

ownerFacilityRoutes.get('/common-meters/:meterId', async (req, res) => {
  res.json({ meter: await commonOut(await ownedCommon(req.landlord, req.params.meterId)) });
});

ownerFacilityRoutes.post('/common-meters', async (req, res) => {
  const body = parse(commonBody, req.body);
  if (!(req.landlord.bank_verified_at && req.landlord.settlement_ref)) {
    throw conflict('Add and verify your payout bank account before adding meters.');
  }
  const existing = await db().get("SELECT landlord_id FROM meters WHERE meter_id = ? AND status != 'removed'", body.meterId);
  if (existing) {
    throw conflict(existing.landlord_id === req.landlord.id ? 'You have already added this meter' : 'This meter is already assigned to another property owner');
  }
  await runChange(req, res, {
    propertyId: body.propertyId,
    action: 'add_common_meter',
    payload: body,
    summary: `Add common meter ${body.meterId} (${body.label}) serving ${body.servedMeterIds.length} flat${body.servedMeterIds.length === 1 ? '' : 's'}`,
    status: 201,
    send: async (meter) => ({ meter: await commonOut(meter) }),
  });
});

ownerFacilityRoutes.patch('/common-meters/:meterId', async (req, res) => {
  const meter = await ownedCommon(req.landlord, req.params.meterId);
  const body = parse(updateBody, req.body);
  const parts = [
    body.label && `rename to "${body.label}"`,
    body.servedMeterIds && `serve ${body.servedMeterIds.length} flat${body.servedMeterIds.length === 1 ? '' : 's'}`,
    body.facilityManagerId !== undefined && (body.facilityManagerId ? 'change its facility manager' : 'remove its facility manager'),
  ].filter(Boolean);
  await runChange(req, res, {
    propertyId: meter.property_id,
    action: 'update_common_meter',
    payload: { meterId: meter.meter_id, body },
    summary: `${meter.common_label || `Common meter ${meter.meter_id}`}: ${parts.join(', ') || 'update'}`,
    send: async (m) => ({ meter: await commonOut(m) }),
  });
});

// The owner (or, in a property, the manager) sets the plan.
ownerFacilityRoutes.put('/common-meters/:meterId/plan', async (req, res) => {
  const meter = await ownedCommon(req.landlord, req.params.meterId);
  const plan = parse(planSchema, req.body);
  await runChange(req, res, {
    propertyId: meter.property_id,
    action: 'set_plan',
    payload: { meterId: meter.meter_id, plan },
    summary: planSummary(meter, plan),
    send: async (m) => ({ meter: await commonOut(m) }),
  });
});

// Approve or reject the facility manager's proposal (in a property: vote on it).
for (const decision of ['approve', 'reject']) {
  ownerFacilityRoutes.post(`/common-meters/:meterId/plan/${decision}`, async (req, res) => {
    const meter = await ownedCommon(req.landlord, req.params.meterId);
    const change = await pendingFmPlan(meter);
    if (change) {
      await vote(change, req.landlord, decision === 'approve');
    } else {
      await decideProposal(meter, decision === 'approve');
    }
    res.json({ meter: await commonOut(await reloadMeter(meter.id)) });
  });
}

/** The open property vote on an FM's plan proposal for this meter, if there is one. */
export async function pendingFmPlan(meter) {
  if (!meter.property_id) return null;
  const rows = await db().all(
    "SELECT * FROM property_changes WHERE property_id = ? AND action = 'set_plan' AND status = 'pending' AND proposed_by LIKE 'fm:%' ORDER BY id DESC",
    meter.property_id,
  );
  return rows.find((c) => JSON.parse(c.payload).meterId === meter.meter_id) ?? null;
}
