// Property owner: facility managers and common meters (mounted under /v1/landlord).
import { Router } from 'express';
import { z } from 'zod';
import { db, now } from '../db.js';
import { asUpstream } from '../geni/client.js';
import { geni } from '../geni/index.js';
import { issueOtp, otpEcho } from '../auth/otp.js';
import { fmInviteEmail, maskEmail, sendEmail } from '../providers/email.js';
import {
  commonDto, decideProposal, planSchema, setPlan, setServedMeters,
} from '../services/facility.js';
import { syncTariff } from '../services/head-end-tariffs.js';
import { notify } from '../services/notifications.js';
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

ownerFacilityRoutes.get('/facility-managers', async (req, res) => {
  const rows = await db().all("SELECT * FROM facility_managers WHERE landlord_id = ? AND status != 'removed' ORDER BY id", req.landlord.id);
  res.json({ facilityManagers: rows.map(fmDto) });
});

ownerFacilityRoutes.post('/facility-managers', async (req, res) => {
  const body = parse(z.object({
    fullName: z.string().trim().min(2, 'Enter their full name').max(120),
    email: z.string().trim().toLowerCase().email('Enter their email address'),
    phone: z.string(),
  }), req.body);
  const phone = normalizePhone(body.phone);
  if (!phone) throw badRequest('Enter their phone number', { phone: 'Invalid phone number' });
  if (await db().get("SELECT id FROM facility_managers WHERE email = ? AND status != 'removed'", body.email)) {
    throw conflict('That email is already a facility manager on smeter');
  }
  const fm = await db().get(
    'INSERT INTO facility_managers (landlord_id, full_name, email, phone) VALUES (?, ?, ?, ?) RETURNING *',
    req.landlord.id, body.fullName, body.email, phone,
  );
  const code = await sendInvite(req.landlord, fm);
  res.status(201).json({ facilityManager: fmDto(fm), sentTo: maskEmail(fm.email), ...otpEcho(code) });
});

// A new setup code (also how a facility manager who forgot their password gets back in).
ownerFacilityRoutes.post('/facility-managers/:id/resend', async (req, res) => {
  const fm = await ownedFm(req.landlord, req.params.id);
  const code = await sendInvite(req.landlord, fm);
  res.json({ sentTo: maskEmail(fm.email), ...otpEcho(code) });
});

ownerFacilityRoutes.delete('/facility-managers/:id', async (req, res) => {
  const fm = await ownedFm(req.landlord, req.params.id);
  await db().run("UPDATE facility_managers SET status = 'removed', removed_at = ? WHERE id = ?", now(), fm.id);
  await db().run('UPDATE meters SET facility_manager_id = NULL WHERE facility_manager_id = ?', fm.id);
  res.json({ ok: true });
});

// ---- Common meters ------------------------------------------------------------------

async function ownedCommon(landlord, meterId) {
  const m = await db().get(
    "SELECT * FROM meters WHERE meter_id = ? AND landlord_id = ? AND kind = 'common' AND status != 'removed'",
    String(meterId), landlord.id,
  );
  if (!m) throw notFound('Common meter not found');
  return m;
}

const commonOut = async (m) => ({ ...meterDto(m), common: await commonDto(m) });

const commonBody = z.object({
  meterId: z.string().trim().regex(/^\d{6,20}$/, 'Enter the serial number printed on the meter'),
  address: z.string().trim().min(3, 'Enter the property address').max(240),
  label: z.string().trim().min(2, 'Say what it powers, e.g. Pool, security lights, lifts').max(80),
  servedMeterIds: z.array(z.string().trim()).max(500).optional().default([]),
  facilityManagerId: z.coerce.number().int().positive().nullable().optional(),
  deliveryMode: z.enum(['ota', 'manual']).optional().default('ota'),
  plan: planSchema.optional(),
});

ownerFacilityRoutes.get('/common-meters', async (req, res) => {
  const rows = await db().all("SELECT * FROM meters WHERE landlord_id = ? AND kind = 'common' AND status != 'removed' ORDER BY id", req.landlord.id);
  res.json({ commonMeters: await Promise.all(rows.map(commonOut)) });
});

ownerFacilityRoutes.get('/common-meters/:meterId', async (req, res) => {
  res.json({ meter: await commonOut(await ownedCommon(req.landlord, req.params.meterId)) });
});

ownerFacilityRoutes.post('/common-meters', async (req, res) => {
  if (!(req.landlord.bank_verified_at && req.landlord.settlement_ref)) {
    throw conflict('Add and verify your payout bank account before adding meters.');
  }
  const body = parse(commonBody, req.body);
  if (body.facilityManagerId) await ownedFm(req.landlord, body.facilityManagerId);
  const existing = await db().get('SELECT * FROM meters WHERE meter_id = ?', body.meterId);
  if (existing && existing.status !== 'removed') {
    throw conflict(existing.landlord_id === req.landlord.id ? 'You have already added this meter' : 'This meter is already assigned to another property owner');
  }
  // Same head-end binding as a tenant meter: the owner's tariff, a smeter customer.
  const client = geni();
  let customerId = `SMC${body.meterId}`;
  let info;
  try {
    info = await client.getMeter(body.meterId);
    if (!info) throw badRequest("We couldn't find that meter serial number. Check the number on the meter.");
    const tariffId = await syncTariff(req.landlord);
    const account = await client.getAccount(body.meterId);
    if (!account) {
      await client.upsertCustomer({ customerId, customerName: `Common: ${body.label}`.slice(0, 60), phone: req.landlord.phone, address: body.address });
    }
    customerId = await client.bindAccount({ customerId, meterId: body.meterId, region: body.address.slice(0, 60), tariffId }, account);
  } catch (err) {
    throw asUpstream(err);
  }
  const values = [
    req.landlord.id, body.address, info.phaseType ?? (info.isThreePhase ? 1 : 0), customerId, body.deliveryMode,
    body.label, body.facilityManagerId ?? null, now(), now(),
  ];
  // Common meters have no tenant, are active at once, and the owner pays their GPRS charge.
  if (existing) {
    const r = await db().run(
      `UPDATE meters SET landlord_id = ?, address = ?, apartment = '', tenant_first_name = NULL, tenant_last_name = NULL,
         tenant_phone = '', tenant_email = NULL, is_three_phase = ?, customer_id = ?, delivery_mode = ?, debt_kobo = 0,
         debt_recovery_percent = 0, service_payer = 'owner', status = 'active', accepted_at = NULL, relay_state = 'connected',
         relay_task_id = NULL, service_due_kobo = 0, service_owner_due_kobo = 0, service_billed_until = NULL,
         kind = 'common', common_label = ?, facility_manager_id = ?, common_plan = NULL, common_plan_proposed = NULL,
         tenancy_started_at = ?, head_end_checked_at = ?, dual_source = false
       WHERE meter_id = ? AND status = 'removed'`,
      ...values, body.meterId,
    );
    if (r.changes !== 1) throw conflict('This meter is already assigned');
  } else {
    await db().run(
      `INSERT INTO meters (landlord_id, address, apartment, tenant_phone, is_three_phase, customer_id, delivery_mode,
         service_payer, status, kind, common_label, facility_manager_id, tenancy_started_at, head_end_checked_at, meter_id)
       VALUES (?, ?, '', '', ?, ?, ?, 'owner', 'active', 'common', ?, ?, ?, ?, ?)`,
      ...values, body.meterId,
    );
  }
  let meter = await db().get('SELECT * FROM meters WHERE meter_id = ?', body.meterId);
  await setServedMeters(meter, body.servedMeterIds);
  if (body.plan) await setPlan(meter, body.plan, { by: 'owner' });
  meter = await db().get('SELECT * FROM meters WHERE id = ?', meter.id);
  if (meter.facility_manager_id) {
    await notify({
      recipientType: 'fm', recipientId: meter.facility_manager_id, kind: 'meter',
      title: 'New common meter',
      body: `${req.landlord.full_name} made you responsible for ${body.label} (meter ${body.meterId}).`,
    });
  }
  res.status(201).json({ meter: await commonOut(meter) });
});

ownerFacilityRoutes.patch('/common-meters/:meterId', async (req, res) => {
  const meter = await ownedCommon(req.landlord, req.params.meterId);
  const body = parse(z.object({
    label: z.string().trim().min(2).max(80).optional(),
    servedMeterIds: z.array(z.string().trim()).max(500).optional(),
    facilityManagerId: z.coerce.number().int().positive().nullable().optional(),
  }), req.body);
  if (body.facilityManagerId) await ownedFm(req.landlord, body.facilityManagerId);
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
      body: `${req.landlord.full_name} made you responsible for ${body.label ?? meter.common_label ?? 'a common meter'} (meter ${meter.meter_id}).`,
    });
  }
  res.json({ meter: await commonOut(await db().get('SELECT * FROM meters WHERE id = ?', meter.id)) });
});

// The owner sets the plan directly (approved at once).
ownerFacilityRoutes.put('/common-meters/:meterId/plan', async (req, res) => {
  const meter = await ownedCommon(req.landlord, req.params.meterId);
  await setPlan(meter, parse(planSchema, req.body), { by: 'owner' });
  res.json({ meter: await commonOut(await db().get('SELECT * FROM meters WHERE id = ?', meter.id)) });
});

// Approve or reject the facility manager's proposal.
for (const decision of ['approve', 'reject']) {
  ownerFacilityRoutes.post(`/common-meters/:meterId/plan/${decision}`, async (req, res) => {
    const meter = await ownedCommon(req.landlord, req.params.meterId);
    await decideProposal(meter, decision === 'approve');
    res.json({ meter: await commonOut(await db().get('SELECT * FROM meters WHERE id = ?', meter.id)) });
  });
}
