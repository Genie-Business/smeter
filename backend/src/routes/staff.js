// Admin dashboard API for the smeter team: content editing, property owners,
// meters, purchases, onboarding leads. Read-mostly over operational data.
import { randomBytes } from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { db, now } from '../db.js';
import { requireStaff } from '../auth/middleware.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { signAccessToken } from '../auth/tokens.js';
import { contentHistory, getContent, resetContent, restoreContent, saveContent } from '../services/content.js';
import {
  PAYMENT_CHANNELS, getPaymentSettings, getTariffSettings, paymentSettingsDefaults, resetPaymentSettings,
  resetTariffSettings, savePaymentSettings, saveTariffSettings, tariffImpact, tariffSettingsDefaults, tariffSettingsSchema,
  geniSettingsDefaults, getGeniSettings, mergeGeniInput, publicGeniSettings, resetGeniSettings, saveGeniSettings,
} from '../services/settings.js';
import { asUpstream, GeniClient } from '../geni/client.js';
import { geni, geniMode, refreshGeni } from '../geni/index.js';
import { applyDualSource, dualSourceFields } from '../services/dual-source.js';
import { notify } from '../services/notifications.js';
import { commonDto, commonMeterFor } from '../services/facility.js';
import { changeDto, propertyDto } from '../services/properties.js';
import {
  SERVICE_KINDS, headEndTokenRecords, issueServiceToken, listServiceTokens, listSettingTasks, sendSettingTask,
} from '../services/service-tokens.js';
import { liveReading, unitsBalance } from '../services/usage.js';
import { unverifiedPayoutAccounts } from '../services/payout-accounts.js';
import { ownerPricesSchema, setOwnerPrices } from '../services/owner-prices.js';
import { landlordPurchaseDto } from '../services/vending.js';
import { badRequest, conflict, notFound, unauthorized, upstream } from '../util/errors.js';
import { koboToNaira, pageParams, parse } from '../util/http.js';
import { rateLimit } from '../util/rateLimit.js';
import { landlordDto, meterDto } from './dto.js';
import { fmDto, sendInvite } from './owner-facility.js';

export const staffRoutes = Router();

const staffDto = (s) => ({ id: s.id, email: s.email, name: s.name, role: s.role, lastLoginAt: s.last_login_at ?? null });

// ---- Auth --------------------------------------------------------------------

staffRoutes.post('/login', rateLimit({ key: 'staff-login', limit: 10, windowMs: 15 * 60 * 1000 }), async (req, res) => {
  const body = parse(z.object({ email: z.string().trim().toLowerCase(), password: z.string().min(1).max(200) }), req.body);
  const staff = await db().get('SELECT * FROM staff WHERE email = ?', body.email);
  if (!staff || !(await verifyPassword(body.password, staff.password_hash))) {
    throw unauthorized('Incorrect email or password');
  }
  await db().run('UPDATE staff SET last_login_at = ? WHERE id = ?', now(), staff.id);
  res.json({ token: await signAccessToken({ role: 'staff', sub: staff.id }), staff: staffDto(staff) });
});

staffRoutes.use(requireStaff());

staffRoutes.get('/me', (req, res) => res.json({ staff: staffDto(req.staff) }));

staffRoutes.get('/users', async (req, res) => {
  res.json({ data: (await db().all('SELECT * FROM staff ORDER BY id')).map(staffDto) });
});

staffRoutes.post('/users', requireStaff({ role: 'owner' }), async (req, res) => {
  const body = parse(
    z.object({
      email: z.string().trim().toLowerCase().email(),
      name: z.string().trim().min(2).max(80),
      password: z.string().min(10, 'Use at least 10 characters').max(200),
      role: z.enum(['owner', 'editor']).default('editor'),
    }),
    req.body,
  );
  const created = await db().get(
    `INSERT INTO staff (email, name, password_hash, role) VALUES (?, ?, ?, ?)
     ON CONFLICT (email) DO NOTHING RETURNING *`,
    body.email, body.name, await hashPassword(body.password), body.role,
  );
  if (!created) throw conflict('That email already has an account');
  res.status(201).json({ staff: staffDto(created) });
});

// ---- Overview ----------------------------------------------------------------

// Payout accounts Paystack hasn't verified (it holds their payouts). Read-only.
staffRoutes.get('/payout-accounts/unverified', async (_req, res) => {
  res.json(await unverifiedPayoutAccounts());
});

staffRoutes.get('/overview', async (_req, res) => {
  const one = (sql, ...a) => db().get(sql, ...a);
  const since30 = new Date(Date.now() - 30 * 86400000).toISOString();
  const today = new Date(new Date().setHours(0, 0, 0, 0)).toISOString();
  const [vended, seriesRows, todayRow, landlords, meters, awaiting, tickets, leads, signups, recent] = await Promise.all([
    one(
      `SELECT COUNT(*) n, COALESCE(SUM(total_kobo),0) gross, COALESCE(SUM(units),0) units,
         COALESCE(SUM(landlord_net_kobo),0) owners, COALESCE(SUM(fee_kobo),0) fees
       FROM purchases WHERE status = 'vended' AND vended_at >= ?`,
      since30,
    ),
    db().all(
      `SELECT substr(vended_at, 1, 10) AS day, COUNT(*) n, SUM(total_kobo) gross FROM purchases
       WHERE status = 'vended' AND vended_at >= ? GROUP BY 1 ORDER BY 1`,
      since30,
    ),
    one(`SELECT COUNT(*) n, COALESCE(SUM(total_kobo),0) gross FROM purchases WHERE status='vended' AND vended_at >= ?`, today),
    one('SELECT COUNT(*) n FROM landlords'),
    one(
      `SELECT COUNT(*) total,
         COUNT(*) FILTER (WHERE status = 'active') active,
         COUNT(*) FILTER (WHERE status = 'invited') invited,
         COUNT(*) FILTER (WHERE delivery_mode = 'manual') manual,
         COUNT(*) FILTER (WHERE relay_state LIKE 'disconnect%') off
       FROM meters WHERE status != 'removed'`,
    ),
    one(`SELECT COUNT(*) n FROM purchases WHERE status IN ('paid','vending')`),
    one(`SELECT COUNT(*) n FROM support_tickets WHERE status != 'resolved'`),
    one(`SELECT COUNT(*) n FROM owner_leads WHERE status = 'new'`),
    one('SELECT COUNT(*) n FROM notify_requests'),
    db().all(`SELECT * FROM purchases ORDER BY id DESC LIMIT 8`),
  ]);
  res.json({
    landlords: landlords.n,
    meters,
    last30: {
      purchases: vended.n,
      gross: koboToNaira(vended.gross),
      units: Math.round(vended.units * 100) / 100,
      toOwners: koboToNaira(vended.owners),
      fees: koboToNaira(vended.fees),
    },
    today: { purchases: todayRow.n, gross: koboToNaira(todayRow.gross) },
    attention: {
      awaitingToken: awaiting.n,
      openTickets: tickets.n,
      newLeads: leads.n,
      notifySignups: signups.n,
    },
    series: seriesRows.map((r) => ({ day: r.day, purchases: r.n, gross: koboToNaira(r.gross) })),
    recent: recent.map(landlordPurchaseDto),
  });
});

// ---- Property owners ----------------------------------------------------------

/** `%term%` for ILIKE, with LIKE wildcards in the term escaped. */
const searchTerm = (v) => `%${String(v ?? '').trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

staffRoutes.get('/landlords', async (req, res) => {
  const { pageSize, offset, page } = pageParams(req.query);
  const q = searchTerm(req.query.search);
  const where = `(l.full_name ILIKE ? OR l.email ILIKE ? OR l.phone ILIKE ?)`;
  const rows = await db().all(
    `SELECT l.*,
       (SELECT COUNT(*) FROM meters m WHERE m.landlord_id = l.id AND m.status != 'removed') meter_count,
       (SELECT COALESCE(SUM(total_kobo),0) FROM purchases p WHERE p.landlord_id = l.id AND p.status = 'vended') collected,
       (SELECT COALESCE(SUM(landlord_net_kobo),0) FROM purchases p WHERE p.landlord_id = l.id AND p.status = 'vended') earned,
       (SELECT MAX(vended_at) FROM purchases p WHERE p.landlord_id = l.id AND p.status = 'vended') last_sale
     FROM landlords l WHERE ${where} ORDER BY l.id DESC LIMIT ? OFFSET ?`,
    q, q, q, pageSize, offset,
  );
  const { n } = await db().get(`SELECT COUNT(*) n FROM landlords l WHERE ${where}`, q, q, q);
  res.json({
    data: rows.map((l) => ({
      ...landlordDto(l),
      createdAt: l.created_at,
      meterCount: l.meter_count,
      collected: koboToNaira(l.collected),
      earned: koboToNaira(l.earned),
      lastSale: l.last_sale,
    })),
    page,
    pageSize,
    total: n,
  });
});

// Set an owner's prices for them (account owners only: it changes what tenants pay).
staffRoutes.put('/landlords/:id/tariff', requireStaff({ role: 'owner' }), async (req, res) => {
  const l = await db().get('SELECT * FROM landlords WHERE id = ?', Number(req.params.id));
  if (!l || l.deleted_at) throw notFound('Property owner not found');
  const body = parse(ownerPricesSchema, req.body);
  const updated = await setOwnerPrices(l, body);
  const fmt = (n) => `₦${n.toFixed(2)}`;
  const parts = [
    body.unitPrice !== undefined ? `${fmt(body.unitPrice)} per kWh for the main supply (PO 1)` : null,
    body.unitPriceB !== undefined ? `${fmt(body.unitPriceB)} per kWh for the second source (PO 2)` : null,
  ].filter(Boolean);
  await notify({
    recipientType: 'landlord', recipientId: l.id, kind: 'tariff',
    title: 'Your prices were updated',
    body: `smeter support set your price to ${parts.join(' and ')}.`,
    steps: ['Your tenants’ next purchases use the new price.', 'You can change it any time from your pricing settings.'],
    action: 'home',
  });
  res.json({ landlord: { ...landlordDto(updated), createdAt: updated.created_at } });
});

staffRoutes.get('/landlords/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw notFound('Property owner not found');
  const l = await db().get('SELECT * FROM landlords WHERE id = ?', id);
  if (!l) throw notFound('Property owner not found');
  const [meters, purchases, totals, fms] = await Promise.all([
    db().all("SELECT * FROM meters WHERE landlord_id = ? AND status != 'removed' ORDER BY id DESC", l.id),
    db().all('SELECT * FROM purchases WHERE landlord_id = ? ORDER BY id DESC LIMIT 30', l.id),
    db().get(
      `SELECT COUNT(*) n, COALESCE(SUM(total_kobo),0) collected, COALESCE(SUM(landlord_net_kobo),0) earned,
         COALESCE(SUM(units),0) units FROM purchases WHERE landlord_id = ? AND status = 'vended'`,
      l.id,
    ),
    db().all(
      `SELECT f.*, (SELECT COUNT(*) FROM meters m WHERE m.facility_manager_id = f.id AND m.status != 'removed') common_count
       FROM facility_managers f WHERE f.landlord_id = ? AND f.status != 'removed' ORDER BY f.id`,
      l.id,
    ),
  ]);
  res.json({
    landlord: { ...landlordDto(l), createdAt: l.created_at },
    facilityManagers: fms.map((f) => ({ ...fmDto(f), commonMeters: Number(f.common_count) })),
    totals: {
      purchases: totals.n,
      collected: koboToNaira(totals.collected),
      earned: koboToNaira(totals.earned),
      units: Math.round(totals.units * 100) / 100,
    },
    meters: meters.map(meterDto),
    purchases: purchases.map(landlordPurchaseDto),
  });
});

// ---- Meters -----------------------------------------------------------------------

staffRoutes.get('/meters', async (req, res) => {
  const { pageSize, offset, page } = pageParams(req.query);
  const q = searchTerm(req.query.search);
  const filters = ["m.status != 'removed'", '(m.meter_id ILIKE ? OR m.address ILIKE ? OR m.tenant_phone ILIKE ? OR m.tenant_first_name ILIKE ? OR l.full_name ILIKE ?)'];
  const args = [q, q, q, q, q];
  if (['ota', 'manual'].includes(req.query.mode)) {
    filters.push('m.delivery_mode = ?');
    args.push(req.query.mode);
  }
  if (['active', 'invited'].includes(req.query.status)) {
    filters.push('m.status = ?');
    args.push(req.query.status);
  }
  const where = filters.join(' AND ');
  const rows = await db().all(
    `SELECT m.*, l.full_name landlord_name,
       (SELECT COALESCE(SUM(total_kobo),0) FROM purchases p WHERE p.meter_id = m.meter_id AND p.status = 'vended') spent,
       (SELECT MAX(vended_at) FROM purchases p WHERE p.meter_id = m.meter_id AND p.status = 'vended') last_purchase
     FROM meters m JOIN landlords l ON l.id = m.landlord_id WHERE ${where} ORDER BY m.id DESC LIMIT ? OFFSET ?`,
    ...args, pageSize, offset,
  );
  const { n } = await db().get(`SELECT COUNT(*) n FROM meters m JOIN landlords l ON l.id = m.landlord_id WHERE ${where}`, ...args);
  res.json({
    data: rows.map((m) => ({
      ...meterDto(m),
      landlordId: m.landlord_id,
      landlordName: m.landlord_name,
      spent: koboToNaira(m.spent),
      lastPurchase: m.last_purchase,
    })),
    page,
    pageSize,
    total: n,
  });
});

staffRoutes.get('/meters/:meterId', async (req, res) => {
  const m = await db().get('SELECT * FROM meters WHERE meter_id = ?', req.params.meterId);
  if (!m) throw notFound('Meter not found');
  const [l, purchases] = await Promise.all([
    db().get('SELECT * FROM landlords WHERE id = ?', m.landlord_id),
    db().all('SELECT * FROM purchases WHERE meter_id = ? ORDER BY id DESC LIMIT 50', m.meter_id),
  ]);
  let live = null;
  try {
    live = m.status === 'removed' ? null : await liveReading(m);
  } catch {
    /* head-end unreachable */
  }
  let common = null;
  let servedBy = null;
  if (m.kind === 'common') {
    common = await commonDto(m);
  } else {
    const c = await commonMeterFor(m);
    if (c) servedBy = { meterId: c.meter_id, label: c.common_label || 'Common areas' };
  }
  res.json({
    meter: meterDto(m),
    landlord: l ? { id: l.id, fullName: l.full_name, phone: l.phone, email: l.email } : null,
    common,
    servedBy,
    live,
    balance: m.status === 'removed' ? null : await meterBalanceView(m),
    purchases: purchases.map(landlordPurchaseDto),
  });
});

// Units shown on the meter's display right now: units left counts forward from it.
staffRoutes.put('/meters/:meterId/balance', requireStaff({ role: 'owner' }), async (req, res) => {
  const meter = await db().get("SELECT * FROM meters WHERE meter_id = ? AND status != 'removed'", req.params.meterId);
  if (!meter) throw notFound('Meter not found');
  const body = parse(z.object({ kwh: z.coerce.number().min(0, 'Enter the units on the meter display').max(100000).nullable() }), req.body);
  const updated = await db().get(
    'UPDATE meters SET balance_anchor_kwh = ?, balance_anchor_at = ? WHERE id = ? RETURNING *',
    body.kwh, body.kwh == null ? null : now(), meter.id,
  );
  res.json({ balance: await meterBalanceView(updated) });
});

async function meterBalanceView(m) {
  if (m.delivery_mode === 'manual' || m.kind === 'common') return null;
  const kwh = await unitsBalance(m).catch(() => null);
  return {
    kwh,
    anchorKwh: m.balance_anchor_kwh == null ? null : Number(m.balance_anchor_kwh),
    anchorAt: m.balance_anchor_at ?? null,
  };
}

// ---- Properties with several owners ---------------------------------------------------

staffRoutes.get('/properties', async (req, res) => {
  const { pageSize, offset, page } = pageParams(req.query);
  const q = searchTerm(req.query.search);
  const where = '(p.name ILIKE ? OR p.address ILIKE ? OR l.full_name ILIKE ?)';
  const rows = await db().all(
    `SELECT p.*, l.full_name manager_name,
       (SELECT COUNT(*) FROM property_owners o WHERE o.property_id = p.id AND o.status = 'active') owners,
       (SELECT COUNT(*) FROM meters m WHERE m.property_id = p.id AND m.kind = 'tenant' AND m.status != 'removed') flats,
       (SELECT COUNT(*) FROM meters m WHERE m.property_id = p.id AND m.kind = 'common' AND m.status != 'removed') commons,
       (SELECT COUNT(*) FROM property_changes c WHERE c.property_id = p.id AND c.status = 'pending') pending
     FROM properties p JOIN landlords l ON l.id = p.manager_id WHERE ${where} ORDER BY p.id DESC LIMIT ? OFFSET ?`,
    q, q, q, pageSize, offset,
  );
  const { n } = await db().get(`SELECT COUNT(*) n FROM properties p JOIN landlords l ON l.id = p.manager_id WHERE ${where}`, q, q, q);
  res.json({
    data: rows.map((p) => ({
      id: p.id, name: p.name, address: p.address, createdAt: p.created_at, managerId: p.manager_id, managerName: p.manager_name,
      owners: Number(p.owners), flats: Number(p.flats), commonMeters: Number(p.commons), pendingChanges: Number(p.pending),
    })),
    page,
    pageSize,
    total: n,
  });
});

staffRoutes.get('/properties/:id', async (req, res) => {
  const p = Number.isInteger(Number(req.params.id)) ? await db().get('SELECT * FROM properties WHERE id = ?', Number(req.params.id)) : null;
  if (!p) throw notFound('Property not found');
  const [flats, commons, fms, changes, manager] = await Promise.all([
    db().all(
      `SELECT m.*, l.full_name landlord_name FROM meters m JOIN landlords l ON l.id = m.landlord_id
       WHERE m.property_id = ? AND m.kind = 'tenant' AND m.status != 'removed' ORDER BY l.full_name, m.apartment`,
      p.id,
    ),
    db().all("SELECT * FROM meters WHERE property_id = ? AND kind = 'common' AND status != 'removed' ORDER BY id", p.id),
    db().all("SELECT * FROM facility_managers WHERE property_id = ? AND status != 'removed' ORDER BY id", p.id),
    db().all('SELECT * FROM property_changes WHERE property_id = ? ORDER BY id DESC LIMIT 50', p.id),
    db().get('SELECT id, full_name FROM landlords WHERE id = ?', p.manager_id),
  ]);
  const ownerIds = new Map((await db().all("SELECT id, landlord_id FROM property_owners WHERE property_id = ? AND status != 'removed'", p.id)).map((o) => [o.id, o.landlord_id]));
  const dto = await propertyDto(p, null);
  res.json({
    property: { ...dto, owners: dto.owners.map((o) => ({ ...o, landlordId: ownerIds.get(o.id) ?? null })), manager: manager ? { id: manager.id, fullName: manager.full_name } : null, createdAt: p.created_at },
    flats: flats.map((m) => ({ ...meterDto(m), landlordId: m.landlord_id, landlordName: m.landlord_name })),
    commonMeters: await Promise.all(commons.map(async (m) => ({ ...meterDto(m), common: await commonDto(m) }))),
    facilityManagers: fms.map(fmDto),
    changes: await Promise.all(changes.map((c) => changeDto(c))),
  });
});

// ---- Facility managers ---------------------------------------------------------------

staffRoutes.get('/facility-managers', async (req, res) => {
  const { pageSize, offset, page } = pageParams(req.query);
  const q = searchTerm(req.query.search);
  const where = "f.status != 'removed' AND (f.full_name ILIKE ? OR f.email ILIKE ? OR f.phone ILIKE ? OR l.full_name ILIKE ?)";
  const rows = await db().all(
    `SELECT f.*, l.full_name landlord_name,
       (SELECT COUNT(*) FROM meters m WHERE m.facility_manager_id = f.id AND m.status != 'removed') common_count,
       (SELECT COUNT(*) FROM tamper_tokens t WHERE t.fm_id = f.id) token_count,
       (SELECT MAX(created_at) FROM tamper_tokens t WHERE t.fm_id = f.id) last_token
     FROM facility_managers f JOIN landlords l ON l.id = f.landlord_id WHERE ${where} ORDER BY f.id DESC LIMIT ? OFFSET ?`,
    q, q, q, q, pageSize, offset,
  );
  const { n } = await db().get(`SELECT COUNT(*) n FROM facility_managers f JOIN landlords l ON l.id = f.landlord_id WHERE ${where}`, q, q, q, q);
  res.json({
    data: rows.map((f) => ({
      ...fmDto(f),
      landlordId: f.landlord_id,
      landlordName: f.landlord_name,
      commonMeters: Number(f.common_count),
      tamperCodes: Number(f.token_count),
      lastTamperCode: f.last_token ?? null,
    })),
    page,
    pageSize,
    total: n,
  });
});

async function staffFm(id) {
  const fm = Number.isInteger(Number(id)) ? await db().get("SELECT * FROM facility_managers WHERE id = ? AND status != 'removed'", Number(id)) : null;
  if (!fm) throw notFound('Facility manager not found');
  return fm;
}

staffRoutes.get('/facility-managers/:id', async (req, res) => {
  const fm = await staffFm(req.params.id);
  const [l, commons, tokens, charges] = await Promise.all([
    db().get('SELECT id, full_name, email, phone FROM landlords WHERE id = ?', fm.landlord_id),
    db().all("SELECT * FROM meters WHERE facility_manager_id = ? AND status != 'removed' ORDER BY id", fm.id),
    listServiceTokens({ fmId: fm.id }),
    db().all('SELECT * FROM purchases WHERE fm_id = ? ORDER BY id DESC LIMIT 50', fm.id),
  ]);
  res.json({
    facilityManager: { ...fmDto(fm), payoutSchedule: fm.payout_schedule ?? 'daily', bankVerifiedAt: fm.bank_verified_at ?? null },
    landlord: l ? { id: l.id, fullName: l.full_name, email: l.email, phone: l.phone } : null,
    commonMeters: await Promise.all(commons.map(async (m) => ({ ...meterDto(m), common: await commonDto(m) }))),
    tamperTokens: tokens,
    purchases: charges.map(landlordPurchaseDto),
  });
});

// A new setup code by email (also how a facility manager who forgot their password gets back in).
staffRoutes.post('/facility-managers/:id/resend', async (req, res) => {
  const fm = await staffFm(req.params.id);
  const l = await db().get('SELECT * FROM landlords WHERE id = ?', fm.landlord_id);
  await sendInvite(l, fm);
  res.json({ ok: true });
});

staffRoutes.delete('/facility-managers/:id', requireStaff({ role: 'owner' }), async (req, res) => {
  const fm = await staffFm(req.params.id);
  await db().run("UPDATE facility_managers SET status = 'removed', removed_at = ? WHERE id = ?", now(), fm.id);
  await db().run('UPDATE meters SET facility_manager_id = NULL WHERE facility_manager_id = ?', fm.id);
  await notify({
    recipientType: 'landlord', recipientId: fm.landlord_id, kind: 'security',
    title: 'Facility manager removed',
    body: `smeter support removed ${fm.full_name} as your facility manager. Their common meters are now unassigned.`,
  });
  res.json({ ok: true });
});

// Turn a meter's second power source on or off for an owner (account owners only:
// it changes what the meter is billed and sold at).
staffRoutes.patch('/meters/:meterId', requireStaff({ role: 'owner' }), async (req, res) => {
  const meter = await db().get("SELECT * FROM meters WHERE meter_id = ? AND status != 'removed'", req.params.meterId);
  if (!meter) throw notFound('Meter not found');
  const body = parse(z.object(dualSourceFields), req.body);
  const landlord = await db().get('SELECT * FROM landlords WHERE id = ?', meter.landlord_id);
  const updated = await applyDualSource({ meter, landlord, body });
  const changed = Boolean(updated.dual_source) !== Boolean(meter.dual_source)
    || Boolean(updated.source_b_prepaid) !== Boolean(meter.source_b_prepaid);
  if (changed) {
    await notify({
      recipientType: 'landlord', recipientId: landlord.id, kind: 'meter',
      title: 'Meter power sources updated',
      body: `smeter support ${updated.dual_source ? 'set up two power sources' : 'switched off the second power source'} on meter ${meter.meter_id}.`,
    });
  }
  res.json({ meter: meterDto(updated) });
});

staffRoutes.get('/purchases', async (req, res) => {
  const { pageSize, offset, page } = pageParams(req.query);
  const statuses = ['pending', 'paid', 'vending', 'vended', 'failed', 'abandoned'];
  const status = statuses.includes(req.query.status) ? req.query.status : null;
  const where = status ? 'status = ?' : '1=1';
  const args = status ? [status] : [];
  const rows = await db().all(`SELECT * FROM purchases WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, ...args, pageSize, offset);
  const { n } = await db().get(`SELECT COUNT(*) n FROM purchases WHERE ${where}`, ...args);
  res.json({ data: rows.map(landlordPurchaseDto), page, pageSize, total: n });
});

// ---- Service tokens and meter settings ------------------------------------------
// Clear tamper, clear credit (PO 1 / PO 2) and power-limit tokens, plus setting tasks.
// Anyone on the team can see them; only account owners can issue them.

const meterIdField = z.string().trim().regex(/^\d{6,20}$/, 'Enter the meter serial number');
const queryText = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

staffRoutes.get('/service-tokens', async (req, res) => {
  const kind = SERVICE_KINDS.includes(req.query.kind) ? req.query.kind : null;
  res.json({ data: await listServiceTokens({ meterId: queryText(req.query.meterId), kind }) });
});

staffRoutes.post('/service-tokens', requireStaff({ role: 'owner' }), async (req, res) => {
  const body = parse(z.object({
    kind: z.enum(SERVICE_KINDS),
    meterId: meterIdField,
    reason: z.string().trim().min(3, 'Say why this token is being issued').max(200),
    // Watts. Meters report their own limit in W (e.g. 23000 = 23 kW).
    maximumPower: z.coerce.number().int('Use whole watts').min(100, 'At least 100 W').max(200000, 'At most 200,000 W').optional(),
    sendToMeter: z.boolean().optional().default(false),
  }), req.body);
  if (body.kind === 'power_limit' && body.maximumPower === undefined) {
    throw badRequest('Enter the power limit in watts', { maximumPower: 'Required for a power limit' });
  }
  res.status(201).json({ serviceToken: await issueServiceToken({ ...body, staff: req.staff }) });
});

// Older admin builds: the tamper-only routes, now a kind of service token.
staffRoutes.get('/tamper-tokens', async (req, res) => {
  res.json({ data: await listServiceTokens({ meterId: queryText(req.query.meterId), kind: 'clear_tamper' }) });
});
staffRoutes.post('/tamper-tokens', requireStaff({ role: 'owner' }), async (req, res) => {
  const body = parse(z.object({
    meterId: meterIdField,
    reason: z.string().trim().min(3, 'Say why the tamper alarm is being cleared').max(200),
  }), req.body);
  res.status(201).json({ tamperToken: await issueServiceToken({ ...body, kind: 'clear_tamper', staff: req.staff }) });
});

// Every token the head-end has on record for a meter (credit PO 1 / PO 2, clear
// credit, clear tamper, power limit), for reconciling with smeter's own records.
staffRoutes.get('/meters/:meterId/head-end-tokens', async (req, res) => {
  const { meterId } = parse(z.object({ meterId: meterIdField }), req.params);
  res.json({ records: await headEndTokenRecords(meterId) });
});

// Meter settings written over GPRS, by the head-end's protocol id for the setting.
staffRoutes.get('/meters/:meterId/setting-tasks', async (req, res) => {
  const { meterId } = parse(z.object({ meterId: meterIdField }), req.params);
  res.json({ data: await listSettingTasks(meterId) });
});
staffRoutes.post('/meters/:meterId/setting-tasks', requireStaff({ role: 'owner' }), async (req, res) => {
  const { meterId } = parse(z.object({ meterId: meterIdField }), req.params);
  const body = parse(z.object({
    protocolId: z.coerce.number().int('Use the setting’s protocol id').min(0).max(999999),
    data: z.string().trim().max(500).optional().default(''),
    reason: z.string().trim().min(3, 'Say why this setting is being changed').max(200),
  }), req.body);
  res.status(201).json({ settingTask: await sendSettingTask({ meterId, ...body, staff: req.staff }) });
});

// ---- Leads & sign-ups ---------------------------------------------------------------

staffRoutes.get('/leads', async (req, res) => {
  const { pageSize, offset, page } = pageParams(req.query);
  const rows = await db().all('SELECT * FROM owner_leads ORDER BY id DESC LIMIT ? OFFSET ?', pageSize, offset);
  const { n } = await db().get('SELECT COUNT(*) n FROM owner_leads');
  res.json({
    data: rows.map((r) => ({
      id: r.id,
      fullName: r.full_name,
      phone: r.phone,
      email: r.email,
      city: r.city,
      propertyType: r.property_type,
      units: r.units,
      message: r.message,
      status: r.status,
      note: r.note,
      createdAt: r.created_at,
    })),
    page,
    pageSize,
    total: n,
  });
});

staffRoutes.patch('/leads/:id', async (req, res) => {
  const body = parse(
    z.object({
      status: z.enum(['new', 'contacted', 'surveyed', 'onboarded', 'closed']).optional(),
      note: z.string().trim().max(2000).optional(),
    }),
    req.body,
  );
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw notFound('Lead not found');
  const r = await db().run(
    'UPDATE owner_leads SET status = COALESCE(?, status), note = COALESCE(?, note) WHERE id = ?',
    body.status ?? null, body.note ?? null, id,
  );
  if (r.changes !== 1) throw notFound('Lead not found');
  res.json({ ok: true });
});

staffRoutes.get('/notify-requests', async (_req, res) => {
  const rows = await db().all('SELECT * FROM notify_requests ORDER BY id DESC LIMIT 500');
  res.json({ data: rows.map((r) => ({ id: r.id, contact: r.contact, platform: r.platform, createdAt: r.created_at })) });
});

// ---- Content ------------------------------------------------------------------------

staffRoutes.get('/content/:key', async (req, res) => {
  res.json({ ...(await getContent(req.params.key)), history: await contentHistory(req.params.key) });
});

staffRoutes.put('/content/:key', async (req, res) => {
  const body = parse(z.object({ data: z.record(z.string(), z.any()), version: z.number().int().min(0).optional() }), req.body);
  const saved = await saveContent(req.params.key, body.data, req.staff.id, body.version);
  res.json({ ...saved, history: await contentHistory(req.params.key) });
});

staffRoutes.post('/content/:key/restore', async (req, res) => {
  const { version } = parse(z.object({ version: z.number().int().min(1) }), req.body);
  const saved = await restoreContent(req.params.key, version, req.staff.id);
  res.json({ ...saved, history: await contentHistory(req.params.key) });
});

staffRoutes.post('/content/:key/reset', async (req, res) => {
  const saved = await resetContent(req.params.key, req.staff.id);
  res.json({ ...saved, history: await contentHistory(req.params.key) });
});

// ---- Payment settings -----------------------------------------------------------------
// Everyone on the team can view; only account owners can change them.

const paymentSettingsResponse = (settings) => ({
  settings,
  defaults: paymentSettingsDefaults(),
  channelOptions: PAYMENT_CHANNELS,
});

staffRoutes.get('/settings/payments', async (_req, res) => {
  res.json(paymentSettingsResponse(await getPaymentSettings({ fresh: true })));
});

staffRoutes.put('/settings/payments', requireStaff({ role: 'owner' }), async (req, res) => {
  res.json(paymentSettingsResponse(await savePaymentSettings(req.body ?? {}, req.staff.id)));
});

staffRoutes.post('/settings/payments/reset', requireStaff({ role: 'owner' }), async (_req, res) => {
  res.json(paymentSettingsResponse(await resetPaymentSettings()));
});

// Unit price limits (owners set their own price between these).
const tariffSettingsResponse = async (settings) => ({
  settings,
  defaults: tariffSettingsDefaults(),
  impact: await tariffImpact(settings),
});

staffRoutes.get('/settings/tariff', async (_req, res) => {
  res.json(await tariffSettingsResponse(await getTariffSettings({ fresh: true })));
});

// ?preview: report the impact of unsaved values without saving.
staffRoutes.post('/settings/tariff/preview', async (req, res) => {
  const parsed = tariffSettingsSchema.safeParse({ ...(await getTariffSettings({ fresh: true })), ...(req.body ?? {}) });
  if (!parsed.success) throw badRequest(parsed.error.issues[0].message);
  res.json({ impact: await tariffImpact(parsed.data) });
});

staffRoutes.put('/settings/tariff', requireStaff({ role: 'owner' }), async (req, res) => {
  res.json(await tariffSettingsResponse(await saveTariffSettings(req.body ?? {}, req.staff.id)));
});

staffRoutes.post('/settings/tariff/reset', requireStaff({ role: 'owner' }), async (_req, res) => {
  res.json(await tariffSettingsResponse(await resetTariffSettings()));
});

// ---- Meter head-end connection ---------------------------------------------------
// Owners only: these credentials can mint real tokens.

const geniResponse = (s) => ({ settings: publicGeniSettings(s), defaults: geniSettingsDefaults() });

staffRoutes.get('/settings/geni', requireStaff({ role: 'owner' }), async (_req, res) => {
  res.json(geniResponse(await getGeniSettings({ fresh: true })));
});

staffRoutes.put('/settings/geni', requireStaff({ role: 'owner' }), async (req, res) => {
  res.json(geniResponse(await saveGeniSettings(req.body, req.staff.id)));
});

staffRoutes.post('/settings/geni/reset', requireStaff({ role: 'owner' }), async (_req, res) => {
  res.json(geniResponse(await resetGeniSettings()));
});

// Sign in with the entered details (unsaved), optionally looking up a meter. Read-only.
staffRoutes.post('/settings/geni/test', requireStaff({ role: 'owner' }), async (req, res) => {
  const { meterId, ...input } = req.body ?? {};
  const s = await mergeGeniInput({ ...input, mode: 'live' });
  const client = new GeniClient({ ...config.geni, ...s, mode: 'live' });
  try {
    await client.login();
  } catch (err) {
    return res.json({ ok: false, message: `Sign-in failed: ${err.message}` });
  }
  let meter;
  if (meterId) {
    try {
      const m = await client.getMeter(String(meterId).trim());
      meter = m ? { found: true, meterId: m.meterId, threePhase: m.isThreePhase } : { found: false };
    } catch (err) {
      meter = { found: false, error: err.message };
    }
  }
  res.json({ ok: true, message: 'Signed in to the head-end.', meter });
});

// Image upload for content fields. Raw body; type sniffed from magic bytes.
// Stored in the database (serverless hosts have no persistent disk) and served
// from /uploads/:name. Vercel caps request bodies at 4.5 MB.
const SIGNATURES = [
  { ext: 'png', mime: 'image/png', test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'webp', mime: 'image/webp', test: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
];

staffRoutes.post('/uploads', express.raw({ type: ['image/*', 'application/octet-stream'], limit: '4mb' }), async (req, res) => {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length < 16) throw badRequest('Choose an image to upload');
  const kind = SIGNATURES.find((s) => s.test(buf));
  if (!kind) throw badRequest('Only PNG, JPEG or WebP images are supported');
  const name = `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}.${kind.ext}`;
  await db().run('INSERT INTO uploads (name, mime, data) VALUES (?, ?, ?)', name, kind.mime, buf);
  res.status(201).json({ url: `/uploads/${name}`, absoluteUrl: `${config.publicUrl}/uploads/${name}` });
});

/** Serves uploaded images (public; names are random and immutable). */
export async function serveUpload(req, res) {
  const name = String(req.params.name ?? '');
  if (!/^[a-z0-9-]+\.(png|jpg|webp)$/.test(name)) throw notFound();
  const row = await db().get('SELECT mime, data FROM uploads WHERE name = ?', name);
  if (!row) throw notFound();
  res.set({ 'Content-Type': row.mime, 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.send(Buffer.from(row.data));
}

/** Create the first owner account from env on boot if there are no staff yet. */
export async function bootstrapStaff() {
  const { email, password, name } = config.bootstrapStaff;
  if (!email || !password) return;
  const { n } = await db().get('SELECT COUNT(*) n FROM staff');
  if (n > 0) return;
  const created = await db().run(
    "INSERT INTO staff (email, name, password_hash, role) VALUES (?, ?, ?, 'owner') ON CONFLICT (email) DO NOTHING",
    email.toLowerCase(), name, await hashPassword(password),
  );
  if (created.changes) console.log(`[staff] created admin dashboard owner account for ${email}`);
}
