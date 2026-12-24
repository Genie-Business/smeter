// The dashboard shows the meter's own credit when it reported one recently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meterReportedBalance } from '../src/services/usage.js';

const now = Date.parse('2026-12-13T12:00:00Z');

test('uses a recent meter-reported balance', () => {
  assert.deepEqual(meterReportedBalance({ meterBalanceKwh: 41.237, readingAt: '2026-12-13T11:30:00Z' }, now), {
    kwh: 41.24,
    at: '2026-12-13T11:30:00.000Z',
  });
});

test('ignores a missing, invalid or stale balance', () => {
  assert.equal(meterReportedBalance(null, now), null);
  assert.equal(meterReportedBalance({ meterBalanceKwh: null, readingAt: '2026-12-13T11:30:00Z' }, now), null);
  assert.equal(meterReportedBalance({ meterBalanceKwh: 5, readingAt: null }, now), null);
  assert.equal(meterReportedBalance({ meterBalanceKwh: 5, readingAt: '2026-12-11T11:30:00Z' }, now), null);
});

test('never shows a negative balance', () => {
  assert.equal(meterReportedBalance({ meterBalanceKwh: -2, readingAt: '2026-12-13T11:59:00Z' }, now).kwh, 0);
});

// ---- Usage from hourly power samples, and the meter's own credit register ----
import { energyFromPower } from '../src/geni/parse.js';
import { startServer } from './helpers.js';
import { setGeni } from '../src/geni/index.js';
import { actualBalance, usageReport } from '../src/services/usage.js';

const H = 3600e3;
const at = (ms) => new Date(ms);

test('energy from power samples averages neighbours and skips long gaps', () => {
  const t0 = Date.parse('2026-12-13T10:00:00Z');
  const rs = energyFromPower([
    { at: at(t0), kw: 0.2 },
    { at: at(t0 + H), kw: 0.4 }, // +0.3 kWh
    { at: at(t0 + 2 * H), kw: 0.4 }, // +0.4
    { at: at(t0 + 8 * H), kw: 1 }, // 6 h gap: nothing
  ]);
  assert.deepEqual(rs.map((r) => Math.round(r.kwh * 100) / 100), [0, 0.3, 0.7, 0.7]);
});

/** A head-end like the real one for a meter with no energy curve: hourly power only. */
function powerOnlyHeadEnd({ residual } = {}) {
  const hourly = (from, to) => {
    const rows = [];
    for (let t = Math.ceil(new Date(from).getTime() / H) * H; t <= new Date(to).getTime(); t += H) {
      rows.push({ meterId: 'M1', currentDate: new Date(t).toISOString(), headline: 'Meter status,Phase-A Voltage,Phase-A Active Power,Phase-B Active Power', data: 'OK,230.0,400,100' });
    }
    return rows.reverse(); // the head-end lists newest first
  };
  return {
    asked: [],
    async loadProfile() { return []; },
    async instantaneous({ from, to }) { return hourly(from, to); },
    async onlineStatus() { return { online: true, lastSeen: new Date().toISOString() }; },
    async readingTasks() {
      return residual ? [{ id: '9', name: 'Residual Amount(kWh)', data: String(residual.kwh), status: 'success', createdAt: residual.at, updatedAt: residual.at }] : [];
    },
    async readingTask(t) { this.asked.push(t); return { taskId: '10' }; },
  };
}

const meter = (id) => ({ meter_id: id, delivery_mode: 'ota', is_three_phase: 1, customer_id: 'C1', created_at: new Date(Date.now() - 30 * 24 * H).toISOString() });

test('usage falls back to power readings when the head-end has no energy curve', async () => {
  const api = await startServer();
  try {
    setGeni(powerOnlyHeadEnd());
    const r = await usageReport(meter('M1'), 10000, 'week');
    assert.ok(r.readings > 0);
    assert.ok(r.totalKwh > 0, 'usage shows up');
    assert.match(r.note, /power readings/);
  } finally {
    setGeni(null);
    await api.close();
  }
});

test('actual balance is the meter register less the energy used since it was read', async () => {
  const api = await startServer();
  try {
    const readAt = new Date(Math.floor(Date.now() / H) * H - 3 * H);
    setGeni(powerOnlyHeadEnd({ residual: { kwh: 10, at: readAt } }));
    const b = await actualBalance(meter('M2'), 'a');
    assert.equal(b.at, readAt.toISOString());
    // 0.5 kW for about 3 hours since the reading.
    assert.ok(b.kwh < 10 && b.kwh > 8, `balance ${b.kwh}`);

    setGeni(powerOnlyHeadEnd({ residual: { kwh: 10, at: new Date(Date.now() - 30 * H) } }));
    assert.equal(await actualBalance(meter('M3'), 'a'), null, 'too old: use the estimate');
  } finally {
    setGeni(null);
    await api.close();
  }
});

test('units left counts forward from the figure read off the meter display', async () => {
  const api = await startServer();
  try {
    const { unitsBalance } = await import('../src/services/usage.js');
    setGeni(powerOnlyHeadEnd());
    const at = new Date(Math.floor(Date.now() / H) * H - 3 * H).toISOString();
    const left = await unitsBalance({ ...meter('M4'), balance_anchor_kwh: 12, balance_anchor_at: at });
    // 0.5 kW for about 3 hours since the reading.
    assert.ok(left < 12 && left > 10, `units left ${left}`);
  } finally {
    setGeni(null);
    await api.close();
  }
});

// ---- Dual-source meters: power-based usage split between PO 1 and PO 2 ----
import { sourceShare } from '../src/geni/parse.js';

test('time on PO 2 between two readings comes from the switch events', () => {
  const t0 = Date.parse('2026-12-22T19:00:00Z');
  const share = sourceShare([
    { at: '2026-12-22T19:15:00Z', source: 'b' }, // to PO 2
    { at: '2026-12-22T20:30:00Z', source: 'a' }, // back to PO 1
  ]);
  assert.equal(share(t0, t0 + H), 0.75);
  assert.equal(share(t0 + H, t0 + 2 * H), 0.5);
  assert.equal(share(t0 + 2 * H, t0 + 3 * H), 0);
  assert.equal(sourceShare([{ at: '2026-12-20T00:00:00Z', source: 'b' }])(t0, t0 + H), 1, 'still on PO 2 from an earlier switch');
});

test('each hour of power goes to one source only: the one the meter was on most of that hour', () => {
  const t0 = Date.parse('2026-12-22T19:00:00Z');
  const samples = [0, 1, 2, 3, 4].map((h) => ({ at: at(t0 + h * H), kw: 1 }));
  const rs = energyFromPower(samples, {
    switches: [
      { at: new Date(t0 + 1.35 * H).toISOString(), source: 'b' }, // 20:21: most of 20:00-21:00 on PO 2
      { at: new Date(t0 + 2.2 * H).toISOString(), source: 'a' }, // 21:12: most of 21:00-22:00 on PO 1
      { at: new Date(t0 + 3.5 * H).toISOString(), source: 'b' }, // 22:30: a tie goes to where it ended
    ],
  });
  const perHour = rs.slice(1).map((r, i) => [r.kwh - rs[i].kwh, r.kwhB - rs[i].kwhB]);
  assert.deepEqual(perHour, [[1, 0], [0, 1], [1, 0], [0, 1]]);
  for (const [a, b] of perHour) assert.ok(a === 0 || b === 0, 'never both in one hour');
});

test('power-based usage is filed under the hour it was used in', async () => {
  const { bucketConsumption } = await import('../src/geni/parse.js');
  const t0 = Date.parse('2026-12-22T19:00:00Z');
  const rs = [{ at: at(t0), kwh: 0 }, { at: at(t0 + H), kwh: 1 }];
  const hourOf = (t) => new Date(t.getTime() + H).getUTCHours(); // WAT hour
  assert.deepEqual([...bucketConsumption(rs, hourOf, 'cumulative-start')], [[20, 1]]);
  assert.deepEqual([...bucketConsumption(rs, hourOf, 'cumulative')], [[21, 1]], 'register readings keep their old rule');
});

test('a dual-source meter on power readings reports PO 2 usage', async () => {
  const api = await startServer();
  try {
    const switchedAt = new Date(Math.floor(Date.now() / H) * H - 5 * H).toISOString();
    setGeni({
      ...powerOnlyHeadEnd(),
      async events() { return [{ at: switchedAt, code: 23, content: 'Reserved' }]; }, // to PO 2
    });
    const m = { ...meter('M9'), dual_source: true, created_at: new Date(Date.now() - 10 * H).toISOString() };
    const r = await usageReport(m, 20000, 'week', new Date(), { unitPriceBKobo: 30000 });
    const [a, b] = r.sources;
    assert.ok(b.totalKwh > 2, `PO 2 used ${b.totalKwh}`);
    assert.ok(a.totalKwh > 0 && a.totalKwh < r.totalKwh, `PO 1 used ${a.totalKwh}`);
    assert.equal(Math.round((a.totalKwh + b.totalKwh) * 10), Math.round(r.totalKwh * 10));
  } finally {
    setGeni(null);
    await api.close();
  }
});

test('the day view only counts that day’s readings, not the day before', async () => {
  const api = await startServer();
  try {
    setGeni(powerOnlyHeadEnd()); // 0.5 kW every hour, for whatever range is asked
    const now = new Date();
    const r = await usageReport({ ...meter('M10'), created_at: new Date(Date.now() - 5 * 24 * H).toISOString() }, 10000, 'day', now);
    const hoursSoFar = (now.getTime() - new Date(`${new Date(now.getTime() + H).toISOString().slice(0, 10)}T00:00:00+01:00`).getTime()) / H;
    assert.ok(r.totalKwh <= 0.5 * Math.ceil(hoursSoFar) + 0.01, `today ${r.totalKwh} kWh after ${hoursSoFar.toFixed(1)} h`);
  } finally {
    setGeni(null);
    await api.close();
  }
});
