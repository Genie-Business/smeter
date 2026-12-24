// Usage analytics, the tenant's remaining-units estimate and the live "virtual
// display", all derived from the head-end's load-profile curves.
import { config } from '../config.js';
import { db } from '../db.js';
import { geni } from '../geni/index.js';
import { bucketConsumption, energyColumn, energyColumns, energyFromPower, liveFigures, parseCurveRow, statusFlags } from '../geni/parse.js';
import { koboToNaira } from '../util/http.js';
import { activePower, sourceOfEvent } from './meter-events.js';

const DAY = 24 * 60 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const round = (n, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;

// Periods are computed in West Africa Time (UTC+1, no DST).
const TZ_OFFSET = 60 * 60 * 1000;
const local = (d) => new Date(d.getTime() + TZ_OFFSET);
const fromLocal = (y, m, day = 1, h = 0) => new Date(Date.UTC(y, m, day, h) - TZ_OFFSET);

/**
 * Buckets for a period containing `anchor`. Returns {start, end, buckets[], bucketOf}.
 * bucketOf gives undefined for moments outside [start, end), so readings fetched
 * from before the period (for deltas) or from the previous period never count.
 */
export function periodWindow(period, anchor) {
  const w = periodWindowRaw(period, anchor);
  const inner = w.bucketOf;
  return { ...w, bucketOf: (t) => (t >= w.start && t < w.end ? inner(t) : undefined) };
}

function periodWindowRaw(period, anchor) {
  const a = local(anchor);
  const y = a.getUTCFullYear();
  const m = a.getUTCMonth();
  const d = a.getUTCDate();
  if (period === 'day') {
    const start = fromLocal(y, m, d);
    const buckets = Array.from({ length: 24 }, (_, h) => ({ key: h, label: String(h).padStart(2, '0') }));
    return {
      start, end: new Date(start.getTime() + DAY), buckets,
      bucketOf: (t) => local(t).getUTCHours(),
      label: `${d} ${MONTHS[m]}, ${y}`,
      previous: new Date(start.getTime() - DAY / 2),
    };
  }
  if (period === 'week') {
    const dow = (a.getUTCDay() + 6) % 7; // Monday = 0
    const start = fromLocal(y, m, d - dow);
    const buckets = WEEKDAYS.map((label, i) => ({ key: i, label }));
    return {
      start, end: new Date(start.getTime() + 7 * DAY), buckets,
      bucketOf: (t) => Math.floor((t - start) / DAY),
      label: `Week of ${local(start).getUTCDate()} ${MONTHS[local(start).getUTCMonth()]}`,
      previous: new Date(start.getTime() - DAY),
    };
  }
  if (period === 'year') {
    const start = fromLocal(y, 0, 1);
    return {
      start, end: fromLocal(y + 1, 0, 1),
      buckets: MONTHS.map((label, i) => ({ key: i, label })),
      bucketOf: (t) => (local(t).getUTCFullYear() === y ? local(t).getUTCMonth() : undefined),
      label: String(y),
      previous: new Date(start.getTime() - DAY),
    };
  }
  // month
  const start = fromLocal(y, m, 1);
  const end = fromLocal(y, m + 1, 1);
  const days = Math.round((end - start) / DAY);
  return {
    start, end,
    buckets: Array.from({ length: days }, (_, i) => ({ key: i + 1, label: String(i + 1) })),
    bucketOf: (t) => {
      const l = local(t);
      return l.getUTCMonth() === m && l.getUTCFullYear() === y ? l.getUTCDate() : undefined;
    },
    label: `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m]}, ${y}`,
    previous: new Date(start.getTime() - DAY),
  };
}

/** When the current tenancy began; earlier usage and purchases belong to someone else. */
export function tenancyStart(meter) {
  const t = new Date(meter.tenancy_started_at ?? meter.created_at ?? 0);
  return Number.isNaN(t.getTime()) ? new Date(0) : t;
}

async function readings(meter, from, to) {
  const start = tenancyStart(meter);
  const since = from < start ? start : from;
  if (since >= to) return [];
  const rows = await geni().loadProfile({
    meterId: meter.meter_id,
    isThreePhase: meter.is_three_phase, // 0 single, 1 three-phase, 2 three-phase on CTs
    from: since,
    to,
  });
  const rs = rows.map(parseCurveRow)
    .filter((r) => r.at >= start)
    .map((r) => {
      if (!meter.dual_source) {
        const col = energyColumn(r.values);
        return { at: r.at, kwh: col === undefined ? NaN : r.values[col] };
      }
      const { a, b } = energyColumns(r.values, config.geni.sourceBColumn);
      return {
        at: r.at,
        kwh: a === undefined ? NaN : r.values[a],
        kwhB: b === undefined ? NaN : r.values[b],
      };
    });
  if (rs.some((r) => Number.isFinite(r.kwh))) return rs;
  return powerReadings(meter, since, to);
}

/**
 * Fallback when the head-end keeps no energy curve for a meter: cumulative
 * readings worked out from its (hourly) instantaneous power samples. The array
 * is tagged fromPower so callers bucket it as cumulative.
 */
async function powerReadings(meter, from, to) {
  const rows = await geni().instantaneous({ meterId: meter.meter_id, isThreePhase: meter.is_three_phase, from, to, maxPages: 10 });
  const switches = meter.dual_source ? await sourceSwitches(meter, from, to) : null;
  const rs = energyFromPower(rows.map(parseCurveRow)
    .filter((r) => r.at >= from)
    .map((r) => ({ at: r.at, kw: liveFigures(r.values, { powerUnit: config.geni.powerUnit }).kw })), { switches, initial: sourceBefore(meter, switches) });
  rs.fromPower = true;
  return rs;
}

const SWITCH_LOOKBACK_MS = 14 * DAY; // to know which source the meter was on when the window opens
const switchCache = new Map();

/** A dual-source meter's PO 1 / PO 2 switches ({ at, source }) from its event log, cached briefly. */
async function sourceSwitches(meter, from, to) {
  const key = `${meter.meter_id}:${from.getTime()}:${Math.floor(to.getTime() / 60000)}`;
  const hit = switchCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const events = await geni().events({ meterId: meter.meter_id, from: new Date(from.getTime() - SWITCH_LOOKBACK_MS), to, maxPages: 10 })
    .catch(() => []);
  const value = events.map((e) => ({ at: e.at, source: sourceOfEvent(e) })).filter((e) => e.source);
  if (switchCache.size > 500) switchCache.clear();
  switchCache.set(key, { value, expires: Date.now() + 60_000 });
  return value;
}

/**
 * Which source the meter was on before its first known switch: the other one
 * if it switched, else (no switches in the lookback) the source it is on now.
 */
function sourceBefore(meter, switches) {
  if (!switches) return 'a';
  const first = [...switches].sort((x, y) => new Date(x.at) - new Date(y.at))[0];
  if (first) return first.source === 'b' ? 'a' : 'b';
  return meter.power_source === 'b' ? 'b' : 'a';
}

/** How to bucket a set of readings. */
const modeOf = (rs) => (rs.fromPower ? 'cumulative-start' : config.geni.energyMode);

/** West Africa Time calendar day (YYYY-MM-DD) of a moment. */
export const watDay = (t) => local(t).toISOString().slice(0, 10);

/**
 * Metered energy per WAT calendar day between `from` and `to`:
 * Map(day -> { a, b }) in kWh (b is 0 on single-source meters).
 */
export async function usageByDay(meter, from, to) {
  const rs = from < to ? await readings(meter, new Date(from.getTime() - 2 * 60 * 60 * 1000), to) : [];
  const mode = modeOf(rs);
  const inRange = (t) => (t >= from && t <= to ? watDay(t) : undefined);
  const a = bucketConsumption(rs, inRange, mode);
  const b = meter.dual_source ? bucketConsumption(sourceB(rs), inRange, mode) : new Map();
  const days = new Map();
  for (const [day, kwh] of a) days.set(day, { a: kwh, b: 0 });
  for (const [day, kwh] of b) days.set(day, { a: days.get(day)?.a ?? 0, b: kwh });
  return { days, readings: rs.length, fromPower: Boolean(rs.fromPower) };
}

/** Readings of source B as plain { at, kwh } rows, for bucketConsumption. */
const sourceB = (rs) => rs.map((r) => ({ at: r.at, kwh: r.kwhB }));

const sourceLabels = (meter) => ({ a: meter.source_a_label || 'PO 1', b: meter.source_b_label || 'PO 2' });

function summarise(win, totals, nowTs) {
  // Buckets that haven't started yet are null (not 0) so charts stop at "now"
  // and future days don't dilute the average.
  const bucketMs = (win.end - win.start) / win.buckets.length;
  const started = Math.ceil((nowTs - win.start.getTime()) / bucketMs);
  const elapsed = Math.min(win.buckets.length, Math.max(1, started));
  const points = win.buckets.map((b, i) => ({
    label: b.label,
    kwh: i < elapsed ? round(totals.get(b.key) ?? 0) : null,
  }));
  const total = points.reduce((s, p) => s + (p.kwh ?? 0), 0);
  return { points, total: round(total), avg: round(total / elapsed) };
}

const pctChange = (cur, prev) => (prev > 0 ? round(((cur - prev) / prev) * 100, 1) : null);

/**
 * Manual-token meters send no readings, so "usage" is what was bought: units
 * vended per bucket, same shape as the meter-reading report.
 */
export async function purchasesReport(meter, unitPriceKobo, period = 'month', anchor = new Date(), { unitPriceBKobo = 0 } = {}) {
  const nowTs = Date.now();
  const win = periodWindow(period, anchor);
  const prev = periodWindow(period, win.previous);
  const rows = await db().all(
    `SELECT units, total_kobo, vended_at, source FROM purchases
     WHERE meter_id = ? AND status = 'vended' AND vended_at >= ? AND vended_at >= ? AND vended_at < ?`,
    meter.meter_id, tenancyStart(meter).toISOString(), prev.start.toISOString(), win.end.toISOString(),
  );
  const tally = (w, only) => {
    const units = new Map();
    let spend = 0;
    for (const r of rows) {
      const at = new Date(r.vended_at);
      if (at < w.start || at >= w.end) continue;
      if (only && r.source !== only) continue;
      const key = w.bucketOf(at);
      if (key === undefined) continue;
      units.set(key, (units.get(key) ?? 0) + (r.units ?? 0));
      spend += r.total_kobo;
    }
    return { units, spend };
  };
  const curT = tally(win);
  const prevT = tally(prev);
  const cur = summarise(win, curT.units, nowTs);
  const before = summarise(prev, prevT.units, nowTs);
  const purchasesCount = rows.filter((r) => new Date(r.vended_at) >= win.start).length;
  // A dual-source meter also reports what was bought on each source.
  const sources = meter.dual_source
    ? (() => {
        const parts = {};
        for (const key of ['a', 'b']) {
          const t = tally(win, key);
          parts[key] = { cur: summarise(win, t.units, nowTs), before: summarise(prev, tally(prev, key).units, nowTs) };
        }
        return dualSources(meter, unitPriceKobo, unitPriceBKobo, parts);
      })()
    : null;
  return {
    ...(sources ? { dualSource: true, sources } : {}),
    period,
    source: 'purchases',
    label: win.label,
    from: win.start.toISOString(),
    to: win.end.toISOString(),
    unit: 'kWh',
    points: cur.points,
    totalKwh: cur.total,
    avgUsageKwh: cur.avg,
    avgUsageChangePct: pctChange(cur.total, before.total),
    avgCost: koboToNaira(curT.spend),
    avgCostChangePct: pctChange(curT.spend, prevT.spend),
    previousTotalKwh: before.total,
    projectedNextKwh: before.total,
    purchasesCount,
    unitPrice: koboToNaira(unitPriceKobo),
    note: 'Your meter loads tokens from its remote, so this shows the units you bought rather than metered consumption.',
  };
}

/**
 * Per-source breakdown of a dual-source meter: each source's own series, total
 * and cost at its own price. `parts[key]` = { cur, before } summaries.
 */
function dualSources(meter, unitPriceKobo, unitPriceBKobo, parts) {
  const labels = sourceLabels(meter);
  const price = { a: koboToNaira(unitPriceKobo), b: koboToNaira(unitPriceBKobo || unitPriceKobo) };
  return ['a', 'b'].map((key) => {
    const { cur, before } = parts[key];
    return {
      key,
      label: labels[key],
      prepaid: key === 'a' ? true : Boolean(meter.source_b_prepaid),
      unitPrice: price[key],
      points: cur.points,
      totalKwh: cur.total,
      avgUsageKwh: cur.avg,
      avgUsageChangePct: pctChange(cur.avg, before.avg),
      avgCost: round(cur.avg * price[key]),
      totalCost: round(cur.total * price[key]),
      previousTotalKwh: before.total,
    };
  });
}

/** Add two summarised series point by point (null = bucket not started yet). */
const addPoints = (x, y) => x.map((p, i) => ({ label: p.label, kwh: p.kwh == null ? null : round(p.kwh + (y[i].kwh ?? 0)) }));

export async function usageReport(meter, unitPriceKobo, period = 'month', anchor = new Date(), { unitPriceBKobo = 0 } = {}) {
  if (meter.delivery_mode === 'manual') return purchasesReport(meter, unitPriceKobo, period, anchor, { unitPriceBKobo });
  const nowTs = Date.now();
  const win = periodWindow(period, anchor);
  const prev = periodWindow(period, win.previous);
  const from = new Date(prev.start.getTime() - 2 * 60 * 60 * 1000); // one reading before, for deltas
  const to = new Date(Math.min(win.end.getTime(), nowTs));
  const rs = from < to ? await readings(meter, from, to) : [];
  const mode = modeOf(rs);

  let cur = summarise(win, bucketConsumption(rs, win.bucketOf, mode), nowTs);
  let before = summarise(prev, bucketConsumption(rs, prev.bucketOf, mode), nowTs);
  const price = koboToNaira(unitPriceKobo);
  let sources = null;
  let avgCost = cur.avg * price;
  let prevAvgCost = before.avg * price;
  if (meter.dual_source) {
    const rsB = sourceB(rs);
    const curB = summarise(win, bucketConsumption(rsB, win.bucketOf, mode), nowTs);
    const beforeB = summarise(prev, bucketConsumption(rsB, prev.bucketOf, mode), nowTs);
    sources = dualSources(meter, unitPriceKobo, unitPriceBKobo, { a: { cur, before }, b: { cur: curB, before: beforeB } });
    avgCost = sources[0].avgCost + sources[1].avgCost;
    prevAvgCost = before.avg * sources[0].unitPrice + beforeB.avg * sources[1].unitPrice;
    // The top-level series is the combined total, so a client that doesn't know
    // about sources still shows what the premises used.
    cur = { points: addPoints(cur.points, curB.points), total: round(cur.total + curB.total), avg: round(cur.avg + curB.avg) };
    before = { points: addPoints(before.points, beforeB.points), total: round(before.total + beforeB.total), avg: round(before.avg + beforeB.avg) };
  }

  // Project the next equal-length period from the current daily run-rate.
  const elapsedDays = Math.max(1, Math.min(nowTs, win.end) - win.start) / DAY;
  const lengthDays = (win.end - win.start) / DAY;
  const projectedNext = round((cur.total / elapsedDays) * lengthDays);

  return {
    period,
    source: 'meter',
    label: win.label,
    from: win.start.toISOString(),
    to: win.end.toISOString(),
    unit: 'kWh',
    points: cur.points,
    totalKwh: cur.total,
    avgUsageKwh: cur.avg,
    avgUsageChangePct: pctChange(cur.avg, before.avg),
    avgCost: round(avgCost),
    avgCostChangePct: pctChange(avgCost, prevAvgCost),
    previousTotalKwh: before.total,
    projectedNextKwh: projectedNext,
    unitPrice: price,
    ...(sources ? { dualSource: true, sources } : {}),
    readings: rs.length,
    note: rs.length && rs.fromPower
      ? 'Worked out from the power readings your meter sends every hour, so recent use shows within about an hour.'
      : rs.length
      ? 'The data you see may be 24 to 36 hours old. Readings arrive from the meter network on a delay.'
      : 'Your meter hasn’t sent usage readings for this period yet. They appear here once the meter network receives them.',
  };
}

/**
 * Remaining units estimate ("Points"): units vended in the last 90 days minus
 * consumption since the first of those vends. Returns null when the head-end
 * can't be reached.
 */
/** Units and spend this calendar month (WAT), plus the latest token. */
export async function monthSummary(meter) {
  const win = periodWindow('month', new Date());
  const m = await db().get(
    `SELECT COALESCE(SUM(units), 0) AS units, COALESCE(SUM(total_kobo), 0) AS spend, COUNT(*) AS n
     FROM purchases WHERE meter_id = ? AND status = 'vended' AND vended_at >= ? AND vended_at >= ?`,
    meter.meter_id, win.start.toISOString(), tenancyStart(meter).toISOString(),
  );
  return { units: round(m.units), spend: koboToNaira(m.spend), purchases: m.n };
}

export async function unitsBalance(meter, source = 'a') {
  if (meter.delivery_mode === 'manual') return null; // no readings to subtract
  if (source === 'a' && meter.balance_anchor_at != null && meter.balance_anchor_kwh != null) {
    return anchoredBalance(meter, { kwh: Number(meter.balance_anchor_kwh), at: meter.balance_anchor_at });
  }
  const since = new Date(Math.max(Date.now() - 90 * DAY, tenancyStart(meter).getTime())).toISOString();
  const row = await db().get(
    `SELECT COALESCE(SUM(units), 0) AS units, MIN(vended_at) AS first FROM purchases
     WHERE meter_id = ? AND status = 'vended' AND kind = 'units' AND source = ? AND vended_at >= ?`,
    meter.meter_id, source, since,
  );
  if (!row.first) return 0;
  try {
    const rs = await readings(meter, new Date(new Date(row.first).getTime() - 2 * 60 * 60 * 1000), new Date());
    const firstTs = new Date(row.first).getTime();
    const used = [...bucketConsumption(source === 'b' ? sourceB(rs) : rs, (t) => (t.getTime() >= firstTs ? 'x' : undefined), modeOf(rs)).values()]
      .reduce((s, v) => s + v, 0);
    return round(Math.max(0, row.units - used));
  } catch (err) {
    console.error('[usage] balance unavailable', err.message);
    return null;
  }
}

/**
 * Units left counted forward from a known figure: what the meter held at `at`,
 * plus units vended since, minus energy used since. Null if usage can't be read.
 */
async function anchoredBalance(meter, { kwh, at }, source = 'a') {
  const bought = await db().get(
    `SELECT COALESCE(SUM(units), 0) AS units FROM purchases
     WHERE meter_id = ? AND status = 'vended' AND kind = 'units' AND source = ? AND vended_at > ?`,
    meter.meter_id, source, new Date(at).toISOString(),
  );
  try {
    const atTs = new Date(at).getTime();
    const rs = await readings(meter, new Date(atTs - 2 * 60 * 60 * 1000), new Date());
    const used = [...bucketConsumption(source === 'b' ? sourceB(rs) : rs, (t) => (t.getTime() > atTs ? 'x' : undefined), modeOf(rs)).values()]
      .reduce((sum, v) => sum + v, 0);
    return round(Math.max(0, kwh + Number(bought.units) - used));
  } catch (err) {
    console.error('[usage] balance unavailable', err.message);
    return null;
  }
}

/** How old a meter-reported balance may be before the estimate is shown instead. */
const BALANCE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The credit (kWh) the meter itself last reported, if recent: { kwh, at } or null. */
export function meterReportedBalance(live, now = Date.now()) {
  const kwh = live?.meterBalanceKwh;
  if (kwh == null || !Number.isFinite(kwh) || !live.readingAt) return null;
  const at = new Date(live.readingAt).getTime();
  if (!Number.isFinite(at) || now - at > BALANCE_MAX_AGE_MS) return null;
  return { kwh: round(Math.max(0, kwh)), at: new Date(at).toISOString() };
}

// The meter's "Residual Amount" register: the credit it actually holds.
const RESIDUAL = /residual\s*amount/i;
const S2 = /s2\b/i;
// Ask the meter again at most this often (when a reading protocol id is set).
const BALANCE_REFRESH_MS = 30 * 60 * 1000;
const residualCache = new Map();

/**
 * Latest remaining credit the meter reported through a reading task ({ kwh, at }
 * or null), from the console's reads or ours. When a reading protocol id is
 * configured, also asks the meter for a fresh one now and then (not awaited:
 * the answer is picked up on a later call).
 */
export async function residualReading(meter, source = 'a') {
  if (meter.delivery_mode === 'manual') return null;
  const key = `${meter.meter_id}:${source}`;
  const hit = residualCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const client = geni();
  if (typeof client.readingTasks !== 'function') return null;
  const tasks = (await client.readingTasks(meter.meter_id).catch(() => null)) ?? [];
  const mine = tasks.filter((t) => RESIDUAL.test(t.name) && S2.test(t.name) === (source === 'b'));
  const done = mine.find((t) => t.status === 'success' && t.data != null && Number.isFinite(Number.parseFloat(t.data)));
  const protocolId = source === 'b' ? config.geni.balanceProtocolIdB : config.geni.balanceProtocolId;
  const asked = mine[0]?.createdAt?.getTime() ?? 0;
  if (protocolId && meter.customer_id && Date.now() - asked > BALANCE_REFRESH_MS) {
    client.readingTask({ customerId: meter.customer_id, meterId: meter.meter_id, protocolId })
      .catch((err) => console.warn('[usage] balance reading request failed', err.message));
  }
  const at = done ? done.updatedAt ?? done.createdAt : null;
  const value = done ? { kwh: Number.parseFloat(done.data), at: at.toISOString() } : null;
  residualCache.set(key, { value, expires: Date.now() + 60 * 1000 });
  return value;
}

/**
 * The meter's actual remaining credit, brought up to now ({ kwh, at } or null):
 * its last reported "Residual Amount" (or a balance column in the live reading),
 * plus units vended since and minus energy used since. Null when the meter
 * hasn't reported one within the last day, so callers fall back to the estimate.
 */
export async function actualBalance(meter, source = 'a', live = null) {
  if (meter.delivery_mode === 'manual') return null;
  const register = await residualReading(meter, source).catch(() => null);
  const fromLive = source === 'a' ? meterReportedBalance(live) : null;
  const latest = [register, fromLive].filter(Boolean).sort((x, y) => Date.parse(y.at) - Date.parse(x.at))[0];
  if (!latest || Date.now() - Date.parse(latest.at) > BALANCE_MAX_AGE_MS) return null;
  const at = new Date(latest.at);
  const bought = await db().get(
    `SELECT COALESCE(SUM(units), 0) AS units FROM purchases
     WHERE meter_id = ? AND status = 'vended' AND kind = 'units' AND source = ? AND vended_at > ?`,
    meter.meter_id, source, at.toISOString(),
  );
  let used = 0;
  try {
    const rs = await readings(meter, new Date(at.getTime() - 2 * 60 * 60 * 1000), new Date());
    const atTs = at.getTime();
    used = [...bucketConsumption(source === 'b' ? sourceB(rs) : rs, (t) => (t.getTime() > atTs ? 'x' : undefined), modeOf(rs)).values()]
      .reduce((sum, v) => sum + v, 0);
  } catch (err) {
    console.warn('[usage] usage since the balance reading unavailable', err.message);
  }
  return { kwh: round(Math.max(0, latest.kwh + Number(bought.units) - used)), at: latest.at };
}

const liveCache = new Map();

/** Real-time "virtual display" values; cached briefly to absorb 5s polling. */
export async function liveReading(meter) {
  // No GPRS link in manual mode: never poll the head-end.
  if (meter.delivery_mode === 'manual') {
    return { mode: 'manual', online: false, lastSeen: null, readingAt: null, volts: null, amps: null, kw: null, meterBalanceKwh: null, alarms: [], relayState: meter.relay_state, power: activePower(meter) };
  }
  const hit = liveCache.get(meter.meter_id);
  if (hit && hit.expires > Date.now()) return { ...hit.value, relayState: meter.relay_state, power: activePower(meter) };

  const client = geni();
  const [status, rows] = await Promise.all([
    client.onlineStatus(meter.meter_id).catch(() => ({ online: false, lastSeen: null })),
    client
      .instantaneous({
        meterId: meter.meter_id,
        isThreePhase: meter.is_three_phase,
        from: new Date(Math.max(Date.now() - DAY, tenancyStart(meter).getTime())),
        to: new Date(),
      })
      .catch(() => []),
  ]);
  const latest = rows.map(parseCurveRow).sort((a, b) => b.at - a.at)[0];
  const figures = latest
    ? liveFigures(latest.values, { powerUnit: config.geni.powerUnit })
    : { volts: null, amps: null, kw: null, meterBalanceKwh: null };
  const value = {
    mode: 'ota',
    online: status.online,
    lastSeen: status.lastSeen ?? (latest ? latest.at.toISOString() : null),
    readingAt: latest ? latest.at.toISOString() : null,
    ...figures,
    // Status flags the meter reports with each reading, e.g. "Terminal cover open".
    alarms: latest ? statusFlags(latest.texts) : [],
    relayState: meter.relay_state,
    power: activePower(meter),
  };
  liveCache.set(meter.meter_id, { value, expires: Date.now() + config.liveCacheSeconds * 1000 });
  return value;
}
