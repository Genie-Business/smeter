// Facility manager API (/v1/fm). An FM works on their property owner's meters:
// tamper codes for any of them, and the common meters assigned to them (plan
// proposals, buying their tokens). Their own payout account receives the FM
// service charge (facility plan 3).
import { Router } from 'express';
import { z } from 'zod';
import { db, now } from '../db.js';
import { requireFm } from '../auth/middleware.js';
import { consumeOtp, issueOtp, otpEcho } from '../auth/otp.js';
import { codeEmail, maskEmail, sendEmail } from '../providers/email.js';
import { payments } from '../providers/payments.js';
import { commonDto, planSchema, proposePlan, storePlan } from '../services/facility.js';
import { getProperty, isShared, proposeChange } from '../services/properties.js';
import { refreshMeter } from '../services/meter-sync.js';
import { listNotifications, markAllRead, notify, unreadCount } from '../services/notifications.js';
import { issueServiceToken, listServiceTokens } from '../services/service-tokens.js';
import { liveReading } from '../services/usage.js';
import { createPurchase, getPurchase, purchaseDto, quoteFor, settlePayment } from '../services/vending.js';
import { badRequest, notFound, upstream } from '../util/errors.js';
import { nairaToKobo, parse } from '../util/http.js';
import { channelField } from './tenant.js';
import { namesMatch, quoteDto } from './landlord.js';
import { fmDto, pendingFmPlan, planSummary } from './owner-facility.js';
import { sourcesDto } from './dto.js';

export const fmRoutes = Router();
fmRoutes.use(requireFm());

/** What an FM sees of a meter: no tenant contact details. */
const fmMeterDto = (m) => ({
  meterId: m.meter_id,
  kind: m.kind ?? 'tenant',
  address: m.address,
  apartment: m.apartment,
  commonLabel: m.common_label ?? null,
  tenantName: [m.tenant_first_name, m.tenant_last_name].filter(Boolean).join(' ') || null,
  status: m.status,
  relayState: m.relay_state,
  deliveryMode: m.delivery_mode,
  isMine: m.facility_manager_id != null,
  ...sourcesDto(m),
});

/** Meters an FM works on: the owner's, plus every flat in the FM's property (whoever owns it). */
const SCOPE = "(landlord_id = ? OR (property_id IS NOT NULL AND property_id = ?)) AND status != 'removed'";
const scopeArgs = (req) => [req.landlord.id, req.fm.property_id ?? -1];

async function accountMeter(req, meterId) {
  const m = await db().get(`SELECT * FROM meters WHERE meter_id = ? AND ${SCOPE}`, String(meterId), ...scopeArgs(req));
  if (!m) throw notFound('Meter not found');
  return m;
}

async function myCommon(req, meterId) {
  const m = await db().get(
    "SELECT * FROM meters WHERE meter_id = ? AND landlord_id = ? AND kind = 'common' AND facility_manager_id = ? AND status != 'removed'",
    String(meterId), req.landlord.id, req.fm.id,
  );
  if (!m) throw notFound('That isn’t one of your common meters');
  return m;
}

fmRoutes.get('/me', (req, res) => {
  res.json({ facilityManager: { ...fmDto(req.fm), payoutSchedule: req.fm.payout_schedule }, owner: { name: req.landlord.full_name, phone: req.landlord.phone } });
});

fmRoutes.get('/meters', async (req, res) => {
  const rows = await db().all(`SELECT * FROM meters WHERE ${SCOPE} ORDER BY kind, id`, ...scopeArgs(req));
  res.json({ meters: rows.map((m) => ({ ...fmMeterDto(m), isMine: m.kind === 'common' && m.facility_manager_id === req.fm.id })) });
});

fmRoutes.get('/meters/:meterId', async (req, res) => {
  const meter = await refreshMeter(await accountMeter(req, req.params.meterId));
  let live = null;
  try {
    live = await liveReading(meter);
  } catch {
    /* head-end unreachable */
  }
  res.json({
    meter: fmMeterDto(meter),
    live,
    tamperTokens: await listServiceTokens({ meterId: meter.meter_id, kind: 'clear_tamper' }),
    common: meter.kind === 'common' && meter.facility_manager_id === req.fm.id ? await commonDto(meter) : null,
  });
});

// Tamper codes for any meter in the owner's account.
fmRoutes.post('/meters/:meterId/tamper-token', async (req, res) => {
  const meter = await accountMeter(req, req.params.meterId);
  const body = parse(z.object({
    reason: z.string().trim().min(3, 'Say why the tamper alarm is being cleared').max(200),
    sendToMeter: z.boolean().optional().default(false),
  }), req.body);
  const token = await issueServiceToken({ kind: 'clear_tamper', meterId: meter.meter_id, reason: body.reason, sendToMeter: body.sendToMeter, fm: req.fm });
  res.status(201).json({ tamperToken: token });
});

fmRoutes.get('/tamper-tokens', async (req, res) => {
  const ids = (await db().all(`SELECT meter_id FROM meters WHERE ${SCOPE}`, ...scopeArgs(req))).map((r) => r.meter_id);
  res.json({ data: await listServiceTokens({ meterIds: ids, kind: 'clear_tamper' }) });
});

// ---- Common meters ------------------------------------------------------------------

fmRoutes.get('/common-meters', async (req, res) => {
  const rows = await db().all(
    "SELECT * FROM meters WHERE landlord_id = ? AND kind = 'common' AND facility_manager_id = ? AND status != 'removed' ORDER BY id",
    req.landlord.id, req.fm.id,
  );
  res.json({ commonMeters: await Promise.all(rows.map(async (m) => ({ ...fmMeterDto(m), common: await commonDto(m) }))) });
});

fmRoutes.get('/common-meters/:meterId', async (req, res) => {
  const m = await refreshMeter(await myCommon(req, req.params.meterId));
  let live = null;
  try {
    live = await liveReading(m);
  } catch {
    /* head-end unreachable */
  }
  const purchases = await db().all('SELECT * FROM purchases WHERE meter_id = ? ORDER BY id DESC LIMIT 20', m.meter_id);
  res.json({ meter: { ...fmMeterDto(m), common: await commonDto(m) }, live, purchases: purchases.map((p) => purchaseDto(p)) });
});

// Propose how the common meter is paid for: the owner approves it, or in a property
// with several owners, owners holding a majority of the flats.
fmRoutes.post('/common-meters/:meterId/plan', async (req, res) => {
  const m = await myCommon(req, req.params.meterId);
  const plan = parse(planSchema, req.body);
  if (await isShared(m.property_id)) {
    const property = await getProperty(m.property_id);
    // A new proposal replaces the FM's earlier one for this meter.
    const old = await pendingFmPlan(m);
    if (old) await db().run("UPDATE property_changes SET status = 'rejected', decided_at = ? WHERE id = ?", now(), old.id);
    await db().run('UPDATE meters SET common_plan_proposed = ?, common_plan_proposed_at = ? WHERE id = ?', storePlan(plan), now(), m.id);
    await proposeChange({
      property, action: 'set_plan', payload: { meterId: m.meter_id, plan, fromFm: true },
      summary: `${planSummary(m, plan)} (proposed by ${req.fm.full_name})`, proposedBy: { type: 'fm', id: req.fm.id },
    });
  } else {
    await proposePlan(m, plan, req.fm);
  }
  res.json({ meter: { ...fmMeterDto(m), common: await commonDto(await db().get('SELECT * FROM meters WHERE id = ?', m.id)) } });
});

// Buy power for a common meter (the FM pays; it settles to the owner like any power sale).
fmRoutes.post('/common-meters/:meterId/quote', async (req, res) => {
  const m = await myCommon(req, req.params.meterId);
  const { amount } = parse(z.object({ amount: z.coerce.number().positive('Enter an amount') }), req.body);
  res.json({ quote: quoteDto(await quoteFor(m, req.landlord, nairaToKobo(amount), undefined, { initiatedBy: 'fm' })) });
});

fmRoutes.post('/common-meters/:meterId/purchases', async (req, res) => {
  const m = await myCommon(req, req.params.meterId);
  const body = parse(z.object({ amount: z.coerce.number().positive('Enter an amount'), channel: channelField }), req.body);
  const r = await createPurchase({ meter: m, landlord: req.landlord, amountKobo: nairaToKobo(body.amount), initiatedBy: 'fm', channel: body.channel, fm: req.fm });
  res.status(201).json({ reference: r.reference, authorizationUrl: r.authorizationUrl, quote: quoteDto(r.quote) });
});

fmRoutes.get('/purchases/:reference', async (req, res) => {
  let p = await getPurchase(req.params.reference);
  if (!p || p.fm_id !== req.fm.id) throw notFound('Purchase not found');
  if (p.status === 'pending' || p.status === 'paid') {
    try {
      p = await settlePayment(p.reference, { source: 'poll' });
    } catch (err) {
      console.error('[fm] settle on poll failed', err.message);
    }
  }
  res.json({ purchase: purchaseDto(p) });
});

// ---- Payout account (receives the FM service charge) ---------------------------------

const bankBody = z.object({
  bankCode: z.string().trim().min(2),
  bankName: z.string().trim().min(2).max(80),
  accountNumber: z.string().trim().regex(/^\d{10}$/, 'Account number must be 10 digits'),
});

async function resolveBank(fm, bankCode, accountNumber) {
  try {
    const p = payments();
    return p.name === 'mock'
      ? await p.resolveAccount({ accountNumber, bankCode }, fm.full_name)
      : await p.resolveAccount({ accountNumber, bankCode });
  } catch (err) {
    throw badRequest(`Could not verify that account: ${err.message}`);
  }
}

fmRoutes.get('/banks', async (_req, res) => {
  res.json({ banks: await payments().listBanks() });
});

fmRoutes.post('/bank/request', async (req, res) => {
  const body = parse(bankBody, req.body);
  const { accountName } = await resolveBank(req.fm, body.bankCode, body.accountNumber);
  if (!namesMatch(req.fm.full_name, accountName)) {
    throw badRequest(`The account name "${accountName}" doesn't match your name. Use an account in your name.`);
  }
  const code = await issueOtp({ purpose: 'fm_bank', subject: String(req.fm.id), payload: { ...body, accountName } });
  await sendEmail(codeEmail({
    to: req.fm.email, purpose: 'payout account', code,
    detail: `Use it to confirm ${body.bankName} ••••${body.accountNumber.slice(-4)} as your payout account.`,
  }));
  res.json({ accountName, sentTo: maskEmail(req.fm.email), channel: 'email', ...otpEcho(code) });
});

fmRoutes.post('/bank/confirm', async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim() }), req.body);
  const pending = await consumeOtp({ purpose: 'fm_bank', subject: String(req.fm.id), code });
  let settlementRef;
  try {
    ({ settlementRef } = await payments().createSettlementAccount({
      businessName: req.fm.full_name, bankCode: pending.bankCode, accountNumber: pending.accountNumber, schedule: req.fm.payout_schedule ?? 'daily',
    }));
  } catch (err) {
    throw upstream(`Could not register the payout account: ${err.message}`);
  }
  await db().run(
    `UPDATE facility_managers SET bank_name = ?, bank_code = ?, account_number = ?, account_name = ?, bank_verified_at = ?, settlement_ref = ? WHERE id = ?`,
    pending.bankName, pending.bankCode, pending.accountNumber, pending.accountName, now(), settlementRef, req.fm.id,
  );
  await notify({
    recipientType: 'fm', recipientId: req.fm.id, kind: 'security',
    title: 'Payout account changed',
    body: `Facility charges now settle to ${pending.bankName} ••••${pending.accountNumber.slice(-4)}.`,
  });
  res.json({ facilityManager: fmDto(await db().get('SELECT * FROM facility_managers WHERE id = ?', req.fm.id)) });
});

// ---- Notifications --------------------------------------------------------------------

fmRoutes.get('/notifications', async (req, res) => {
  res.json({ data: await listNotifications('fm', req.fm.id), unread: await unreadCount('fm', req.fm.id) });
});

fmRoutes.post('/notifications/read', async (req, res) => {
  await markAllRead('fm', req.fm.id);
  res.json({ ok: true });
});

