// Day-by-day power history for a meter: energy used on each source, what it
// cost, and what was bought. Backs the app's History screen and its Excel export.
import { z } from 'zod';
import { db } from '../db.js';
import { badRequest } from '../util/errors.js';
import { koboToNaira, parse } from '../util/http.js';
import { buildXlsx } from '../util/xlsx.js';
import { tenancyStart, usageByDay, watDay } from './usage.js';

export const HISTORY_MAX_DAYS = 92;
const DAY = 24 * 60 * 60 * 1000;
const round = (n, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;
/** Midnight WAT at the start of a YYYY-MM-DD day. */
const startOfDay = (day) => new Date(`${day}T00:00:00+01:00`);

/** The days from..to (inclusive, YYYY-MM-DD), newest first. */
function dayList(from, to) {
  const out = [];
  for (let t = startOfDay(to).getTime(); t >= startOfDay(from).getTime(); t -= DAY) out.push(watDay(new Date(t + DAY / 2)));
  return out;
}

/**
 * History between two WAT days (inclusive). Days before the current tenancy
 * or after today are left out. Costs use the owner's current prices.
 */
export async function usageHistory(meter, landlord, { from, to }) {
  const today = watDay(new Date());
  const firstDay = watDay(tenancyStart(meter));
  if (from > to) throw badRequest('The start date must be before the end date', { from: 'Before the end date' });
  const lo = from < firstDay ? firstDay : from;
  const hi = to > today ? today : to;
  if ((startOfDay(hi) - startOfDay(lo)) / DAY + 1 > HISTORY_MAX_DAYS) {
    throw badRequest(`Pick up to ${HISTORY_MAX_DAYS} days at a time`, { from: `Up to ${HISTORY_MAX_DAYS} days` });
  }
  const dual = Boolean(meter.dual_source);
  const labels = { a: meter.source_a_label || 'PO 1', b: meter.source_b_label || 'PO 2' };
  const price = { a: koboToNaira(landlord?.unit_price_kobo ?? 0), b: koboToNaira(landlord?.unit_price_b_kobo || landlord?.unit_price_kobo || 0) };
  const metered = meter.delivery_mode !== 'manual';
  if (lo > hi) return { from, to, dualSource: dual, labels, prices: price, metered, days: [], totals: emptyTotals() };

  const start = startOfDay(lo);
  const end = new Date(Math.min(startOfDay(hi).getTime() + DAY, Date.now()));
  const [energy, bought] = await Promise.all([
    metered ? usageByDay(meter, start, end) : { days: new Map() },
    db().all(
      `SELECT units, total_kobo, vended_at, source FROM purchases
       WHERE meter_id = ? AND status = 'vended' AND kind = 'units' AND vended_at >= ? AND vended_at < ?`,
      meter.meter_id, start.toISOString(), new Date(startOfDay(hi).getTime() + DAY).toISOString(),
    ),
  ]);
  const purchases = new Map();
  for (const p of bought) {
    const day = watDay(new Date(p.vended_at));
    const d = purchases.get(day) ?? { units: 0, unitsB: 0, paid: 0, count: 0 };
    if (p.source === 'b') d.unitsB += Number(p.units) || 0;
    else d.units += Number(p.units) || 0;
    d.paid += Number(p.total_kobo) || 0;
    d.count += 1;
    purchases.set(day, d);
  }
  const days = dayList(lo, hi).map((date) => {
    const e = energy.days.get(date) ?? { a: 0, b: 0 };
    const p = purchases.get(date) ?? { units: 0, unitsB: 0, paid: 0, count: 0 };
    const kwhB = dual ? e.b : 0;
    return {
      date,
      kwh: round(e.a),
      kwhB: round(kwhB),
      totalKwh: round(e.a + kwhB),
      cost: round(e.a * price.a + kwhB * price.b),
      unitsBought: round(p.units),
      unitsBoughtB: round(p.unitsB),
      amountPaid: koboToNaira(p.paid),
      purchases: p.count,
    };
  });
  const totals = days.reduce((t, d) => ({
    kwh: t.kwh + d.kwh, kwhB: t.kwhB + d.kwhB, totalKwh: t.totalKwh + d.totalKwh, cost: t.cost + d.cost,
    unitsBought: t.unitsBought + d.unitsBought, unitsBoughtB: t.unitsBoughtB + d.unitsBoughtB,
    amountPaid: t.amountPaid + d.amountPaid, purchases: t.purchases + d.purchases,
  }), emptyTotals());
  for (const k of Object.keys(totals)) if (k !== 'purchases') totals[k] = round(totals[k]);
  const usedDays = days.filter((d) => d.totalKwh > 0).length;
  return {
    from: lo, to: hi, dualSource: dual, labels, prices: price, metered, days,
    totals: { ...totals, avgDailyKwh: usedDays ? round(totals.totalKwh / days.length) : 0 },
    note: metered
      ? (energy.fromPower ? 'Worked out from the power readings your meter sends every hour, so a day can be off by a little. Costs use the current price.' : 'Costs use the current price.')
      : 'Your meter loads tokens from its keypad, so only what you bought is shown.',
  };
}

const historyQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01').optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31').optional(),
});

/** { from, to } from a request query; default: the last 30 days. */
export function historyRange(query) {
  const q = parse(historyQuery, query);
  const to = q.to ?? watDay(new Date());
  const from = q.from ?? watDay(new Date(Date.parse(`${to}T12:00:00+01:00`) - 29 * DAY));
  return { from, to };
}

/** A meter as its owner sees it: its whole life, not only the current tenancy. */
export const ownerView = (meter) => ({ ...meter, tenancy_started_at: null });

/** Send a history as JSON, or as an .xlsx download when `xlsx` is set. */
export async function sendHistory(res, meter, landlord, query, { xlsx = false } = {}) {
  const h = await usageHistory(meter, landlord, historyRange(query));
  if (!xlsx) return res.json(h);
  const file = buildXlsx(historySheet(h, meter), { sheetName: 'Power history' });
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="smeter-${meter.meter_id}-${h.from}-to-${h.to}.xlsx"`,
    'Cache-Control': 'no-store',
  });
  return res.send(file);
}

function emptyTotals() {
  return { kwh: 0, kwhB: 0, totalKwh: 0, cost: 0, unitsBought: 0, unitsBoughtB: 0, amountPaid: 0, purchases: 0 };
}

/** Spreadsheet rows ({ columns, rows }) for a history, for the Excel export. */
export function historySheet(h, meter) {
  const dual = h.dualSource;
  const columns = [
    { header: 'Date', width: 12, type: 'date' },
    ...(dual
      ? [{ header: `${h.labels.a} used (kWh)`, width: 16 }, { header: `${h.labels.b} used (kWh)`, width: 16 }]
      : []),
    { header: 'Total used (kWh)', width: 16 },
    { header: 'Cost (₦)', width: 14, type: 'money' },
    { header: dual ? `${h.labels.a} units bought (kWh)` : 'Units bought (kWh)', width: 20 },
    ...(dual ? [{ header: `${h.labels.b} units bought (kWh)`, width: 20 }] : []),
    { header: 'Amount paid (₦)', width: 16, type: 'money' },
  ];
  const row = (d, date) => [
    date,
    ...(dual ? [d.kwh, d.kwhB] : []),
    d.totalKwh, d.cost, d.unitsBought,
    ...(dual ? [d.unitsBoughtB] : []),
    d.amountPaid,
  ];
  const rows = [...h.days].reverse().map((d) => row(d, d.date));
  return {
    title: `smeter power history: meter ${meter.meter_id}`,
    subtitle: `${h.from} to ${h.to}${dual ? ` · ${h.labels.a} ₦${h.prices.a}/kWh, ${h.labels.b} ₦${h.prices.b}/kWh` : ` · ₦${h.prices.a}/kWh`}. ${h.note ?? ''}`.trim(),
    columns,
    rows,
    totals: row(h.totals, 'Total'),
  };
}
