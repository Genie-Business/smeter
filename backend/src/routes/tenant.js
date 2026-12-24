import { accrueFmCharge, tenantFacility } from '../services/facility.js';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { requireTenant } from '../auth/middleware.js';
import { geni } from '../geni/index.js';
import { listNotifications, markAllRead, unreadCount } from '../services/notifications.js';
import { describeMeterEvent, sourceOfEvent } from '../services/meter-events.js';
import { accrueServiceCharge } from '../services/service-charge.js';
import { refreshMeter, syncDeliveries, syncPhase } from '../services/meter-sync.js';
import { actualBalance, liveReading, monthSummary, unitsBalance, usageReport, watDay } from '../services/usage.js';
import { historySheet, usageHistory } from '../services/usage-history.js';
import { buildXlsx } from '../util/xlsx.js';
import { createFmChargePayment, createPurchase, createServicePayment, getPurchase, purchaseDto, quoteFor, settlePayment, sourcePrice } from '../services/vending.js';
import { badRequest, notFound } from '../util/errors.js';
import { koboToNaira, nairaToKobo, pageParams, parse } from '../util/http.js';
import { tenantDto } from './dto.js';
import { quoteDto } from './landlord.js';

export const tenantRoutes = Router();
tenantRoutes.use(requireTenant());

const landlordOf = (meter) => db().get('SELECT * FROM landlords WHERE id = ?', meter.landlord_id);

tenantRoutes.get('/me', async (req, res) => {
  res.json({ tenant: tenantDto(req.meter, await landlordOf(req.meter)) });
});

tenantRoutes.patch('/me', async (req, res) => {
  // Phone and delivery mode are managed by the property owner (login codes go
  // to that phone; the owner knows whether the meter has a GPRS link).
  const body = parse(
    z.object({
      firstName: z.string().trim().max(60).optional(),
      lastName: z.string().trim().max(60).optional(),
      email: z.union([z.string().trim().toLowerCase().email('Enter a valid email address'), z.literal('')]).optional(),
    }),
    req.body,
  );
  await db().run(
    `UPDATE meters SET tenant_first_name = COALESCE(?, tenant_first_name), tenant_last_name = COALESCE(?, tenant_last_name),
       tenant_email = COALESCE(?, tenant_email) WHERE id = ?`,
    body.firstName ?? null, body.lastName ?? null, body.email === undefined ? null : body.email || null, req.meter.id,
  );
  const meter = await db().get('SELECT * FROM meters WHERE id = ?', req.meter.id);
  res.json({ tenant: tenantDto(meter, await landlordOf(meter)) });
});

tenantRoutes.get('/dashboard', async (req, res) => {
  req.meter = await accrueServiceCharge(await refreshMeter(req.meter)); // bills a new month before showing what's due
  req.meter = await accrueFmCharge(req.meter); // and the facility manager's charge (facility plan 3)
  await syncDeliveries({ meterId: req.meter.meter_id });
  const dualPrepaid = Boolean(req.meter.dual_source && req.meter.source_b_prepaid);
  const [recent, landlord, last, estimate, estimateB, month, unread, live] = await Promise.all([
    db().all(
      `SELECT * FROM purchases WHERE meter_id = ? AND status IN ('vended','paid','vending','pending')
       ORDER BY id DESC LIMIT 5`,
      req.meter.meter_id,
    ),
    landlordOf(req.meter),
    db().get(
      `SELECT * FROM purchases WHERE meter_id = ? AND status = 'vended' AND token IS NOT NULL ORDER BY vended_at DESC LIMIT 1`,
      req.meter.meter_id,
    ),
    unitsBalance(req.meter),
    req.meter.dual_source && req.meter.source_b_prepaid ? unitsBalance(req.meter, 'b') : null,
    monthSummary(req.meter),
    unreadCount('tenant', req.meter.meter_id),
    liveReading(req.meter).catch(() => null),
  ]);
  // Prefer the credit the meter itself reports; fall back to the purchases-minus-usage estimate.
  const [reported, reportedB] = await Promise.all([
    actualBalance(req.meter, 'a', live).catch(() => null),
    dualPrepaid ? actualBalance(req.meter, 'b').catch(() => null) : null,
  ]);
  const points = reported ? reported.kwh : estimate;
  const pointsB = reportedB ? reportedB.kwh : estimateB;
  res.json({
    facility: await tenantFacility(req.meter),
    tenant: tenantDto(req.meter, landlord),
    points,
    pointsSource: reported ? 'meter' : 'estimate',
    pointsNote: reported
      ? 'Read from your meter and kept up to date with what you buy and use.'
      : req.meter.balance_anchor_at
      ? 'Counted from your meter’s own reading, plus what you’ve bought and less what you’ve used since.'
      : null,
    ...(reported ? { pointsAt: reported.at } : {}),
    ...(req.meter.dual_source && req.meter.source_b_prepaid ? { pointsB } : {}),
    month,
    lastToken: last ? purchaseDto(last) : null,
    recent: recent.map((p) => purchaseDto(p)),
    unreadNotifications: unread,
  });
});

// Virtual display (SM-MON-001): the app polls this every ~5s while visible.
tenantRoutes.get('/live', async (req, res) => {
  res.json(await liveReading(await refreshMeter(req.meter)));
});

tenantRoutes.get('/usage', async (req, res) => {
  const { period, date } = parse(
    z.object({
      period: z.enum(['day', 'week', 'month', 'year']).default('month'),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }),
    req.query,
  );
  const anchor = date ? new Date(`${date}T12:00:00+01:00`) : new Date();
  if (anchor.getTime() > Date.now() + 24 * 3600 * 1000) throw badRequest('That date is in the future');
  const landlord = await landlordOf(req.meter);
  res.json(await usageReport(await syncPhase(req.meter), landlord.unit_price_kobo, period, anchor, { unitPriceBKobo: landlord.unit_price_b_kobo }));
});

// Day-by-day history (History screen) and its Excel export. Default: the last 30 days.
const historyQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01').optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31').optional(),
});
function historyRange(query) {
  const q = parse(historyQuery, query);
  const to = q.to ?? watDay(new Date());
  const from = q.from ?? watDay(new Date(Date.parse(`${to}T12:00:00+01:00`) - 29 * 24 * 3600 * 1000));
  return { from, to };
}

tenantRoutes.get('/usage/history', async (req, res) => {
  const range = historyRange(req.query);
  res.json(await usageHistory(await syncPhase(req.meter), await landlordOf(req.meter), range));
});

tenantRoutes.get('/usage/history.xlsx', async (req, res) => {
  const range = historyRange(req.query);
  const meter = await syncPhase(req.meter);
  const h = await usageHistory(meter, await landlordOf(meter), range);
  const file = buildXlsx(historySheet(h, meter), { sheetName: 'Power history' });
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="smeter-${meter.meter_id}-${h.from}-to-${h.to}.xlsx"`,
    'Cache-Control': 'no-store',
  });
  res.send(file);
});

const amountBody = z.object({
  amount: z.coerce.number().positive('Enter an amount'),
  // Which power source to buy for on a dual-source meter (default: the main one).
  source: z.enum(['a', 'b']).optional().default('a'),
});
// Enabled channels are checked against the admin's payment settings at purchase time.
export const channelField = z.enum(['card', 'bank_transfer', 'ussd']).optional();

// Tariff visibility + fee breakdown before confirming (features 10, SM-PAY-004).
tenantRoutes.post('/quote', async (req, res) => {
  const { amount, source } = parse(amountBody, req.body);
  const landlord = await landlordOf(req.meter);
  res.json({
    quote: quoteDto(await quoteFor(req.meter, landlord, nairaToKobo(amount), undefined, { source })),
    unitPrice: koboToNaira(sourcePrice(req.meter, landlord, source)),
    source,
  });
});

tenantRoutes.post('/purchases', async (req, res) => {
  const { amount, channel, source } = parse(amountBody.extend({ channel: channelField }), req.body);
  const result = await createPurchase({
    meter: req.meter,
    landlord: await landlordOf(req.meter),
    amountKobo: nairaToKobo(amount),
    initiatedBy: 'tenant',
    channel,
    source,
  });
  res.status(201).json({ reference: result.reference, authorizationUrl: result.authorizationUrl, quote: quoteDto(result.quote) });
});

// Pay the outstanding GPRS service charge on its own (when the tenant pays it).
tenantRoutes.post('/service-charge', async (req, res) => {
  const { channel } = parse(z.object({ channel: channelField }), req.body ?? {});
  const result = await createServicePayment({ meter: req.meter, landlord: await landlordOf(req.meter), channel });
  res.status(201).json({
    reference: result.reference,
    authorizationUrl: result.authorizationUrl,
    amount: koboToNaira(result.amount),
    fee: koboToNaira(result.fee),
    total: koboToNaira(result.total),
  });
});

// Pay the facility manager's monthly charge (facility plan 3) on its own.
tenantRoutes.post('/facility-charge', async (req, res) => {
  const { channel } = parse(z.object({ channel: channelField }), req.body ?? {});
  const landlord = await landlordOf(req.meter);
  res.status(201).json(await createFmChargePayment({ meter: req.meter, landlord, channel }));
});

tenantRoutes.get('/purchases', async (req, res) => {
  const { pageSize, offset, page } = pageParams(req.query);
  const where = "meter_id = ? AND status NOT IN ('abandoned')";
  const rows = await db().all(
    `SELECT * FROM purchases WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
    req.meter.meter_id, pageSize, offset,
  );
  const { n } = await db().get(`SELECT COUNT(*) AS n FROM purchases WHERE ${where}`, req.meter.meter_id);
  res.json({ data: rows.map((p) => purchaseDto(p)), page, pageSize, total: n });
});

// Polled by the app after returning from checkout; verifies with the gateway
// if the webhook hasn't landed yet.
tenantRoutes.get('/purchases/:reference', async (req, res) => {
  let p = await getPurchase(req.params.reference);
  if (!p || p.meter_id !== req.meter.meter_id) throw notFound('Purchase not found');
  if (p.status === 'pending' || p.status === 'paid') {
    try {
      p = await settlePayment(p.reference, { source: 'poll' });
    } catch (err) {
      console.error('[tenant] settle on poll failed', err.message);
    }
  }
  if (p.delivery === 'ota_queued') {
    await syncDeliveries({ meterId: p.meter_id });
    p = await getPurchase(p.reference);
  }
  res.json({
    purchase: purchaseDto(p),
    address: req.meter.address,
    apartment: req.meter.apartment,
  });
});

tenantRoutes.get('/notifications', async (req, res) => {
  // Catch up on what the meter reported (power back on, PO switches) first, so
  // the app's background check turns them into phone notifications.
  req.meter = await refreshMeter(req.meter);
  const local = await listNotifications('tenant', req.meter.meter_id);
  // Meter-side events (tamper, low credit, relay and so on) from the head-end.
  let events = [];
  try {
    const raw = await geni().events({
      meterId: req.meter.meter_id,
      from: new Date(Date.now() - 14 * 24 * 3600 * 1000),
      to: new Date(),
    });
    events = raw
      .map((e) => ({ e, d: describeMeterEvent(e, req.meter) }))
      // Power-option switches are stored as their own notifications (kind 'power').
      .filter(({ e, d }) => d && !(req.meter.dual_source && sourceOfEvent(e)))
      .map(({ e, d }) => ({
        id: `meter-${e.code}-${e.at}`,
        kind: 'meter_event',
        title: d.title,
        body: d.body,
        details: d.details ?? null,
        steps: d.steps ?? [],
        action: d.action ?? null,
        read: true,
        createdAt: new Date(e.at).toISOString(),
      }));
  } catch {
    /* head-end unreachable: show local notifications only */
  }
  const data = [...local, ...events].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ data, unread: await unreadCount('tenant', req.meter.meter_id) });
});

tenantRoutes.post('/notifications/read', async (req, res) => {
  await markAllRead('tenant', req.meter.meter_id);
  res.json({ ok: true });
});
