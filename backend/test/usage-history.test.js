// The History screen: day-by-day usage per source, purchases, and the Excel export.
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { after, before, test } from 'node:test';
import { completeOwnerSetup, startServer } from './helpers.js';

const { setGeni } = await import('../src/geni/index.js');
const { usageHistory, historySheet } = await import('../src/services/usage-history.js');
const { buildXlsx, crc32 } = await import('../src/util/xlsx.js');

const H = 3600e3;
const METER = '47006000001';
let api;
let tenant;
let owner;

/** Files in a zip (Buffer) as { path: text }. */
function unzip(buf) {
  const files = {};
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const size = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extra = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString();
    const data = buf.subarray(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size);
    files[name] = inflateRawSync(data).toString();
    i += 30 + nameLen + extra + size;
  }
  return files;
}

before(async () => {
  api = await startServer();
  const reg = await api.call('POST', '/v1/auth/landlord/register', {
    body: { fullName: 'History Owner', email: 'hist@example.com', phone: '08035554444', password: 'correct-horse' },
  });
  owner = reg.body.token;
  await completeOwnerSetup(api, owner);
  const add = await api.call('POST', '/v1/landlord/meters', {
    token: reg.body.token, body: { meterId: METER, address: '4 History Road, Yaba', tenantPhone: '08025554444', tenantEmail: 'hist-tenant@example.com' },
  });
  assert.equal(add.status, 201, add.text);
  const start = await api.call('POST', '/v1/auth/tenant/start', { body: { meterId: METER } });
  const verify = await api.call('POST', '/v1/auth/tenant/verify', { body: { meterId: METER, code: start.body.devCode } });
  tenant = verify.body.token;
});
after(() => api.close());

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('history splits each day between PO 1 and PO 2 and adds what was bought', async () => {
  const now = Date.now();
  const hourly = (from, to) => {
    const rows = [];
    for (let t = Math.ceil(new Date(from).getTime() / H) * H; t <= new Date(to).getTime(); t += H) {
      rows.push({ meterId: 'M', currentDate: new Date(t).toISOString(), headline: 'Meter status,Phase-A Active Power', data: 'OK,1000' }); // 1 kW
    }
    return rows.reverse();
  };
  setGeni({
    async loadProfile() { return []; },
    async instantaneous({ from, to }) { return hourly(from, to); },
    async events() { return [{ at: new Date(now - 6 * H).toISOString(), code: 23, content: 'Reserved' }]; }, // to PO 2, 6 h ago
  });
  try {
    const meter = { meter_id: 'HIST1', delivery_mode: 'ota', dual_source: true, is_three_phase: 0, created_at: new Date(now - 3 * 24 * H).toISOString() };
    const old = { ...meter, created_at: '2025-01-01T00:00:00Z' };
    const h = await usageHistory(old, { unit_price_kobo: 20000, unit_price_b_kobo: 30000 }, { from: '2025-06-01', to: '2025-12-01' }).catch((e) => e);
    assert.match(String(h.message), /up to 92 days/i, 'long ranges are refused');
    const today = new Date(now + H).toISOString().slice(0, 10);
    const from = new Date(now + H - 2 * 24 * H).toISOString().slice(0, 10);
    const r = await usageHistory(meter, { unit_price_kobo: 20000, unit_price_b_kobo: 30000 }, { from, to: today });
    assert.equal(r.days[0].date, today, 'newest first');
    const totalB = r.days.reduce((t, d) => t + d.kwhB, 0);
    assert.ok(Math.abs(totalB - 6) < 1.01, `about 6 kWh on PO 2, got ${totalB}`);
    assert.ok(r.totals.kwh > 20, `PO 1 used ${r.totals.kwh}`);
    assert.ok(Math.abs(r.totals.cost - (r.totals.kwh * 200 + r.totals.kwhB * 300)) < 1, 'each source at its own price');

    const files = unzip(buildXlsx(historySheet(r, meter)));
    assert.ok(files['xl/worksheets/sheet1.xml'].includes('PO 2 used (kWh)'));
    assert.ok(files['[Content_Types].xml'].includes('spreadsheetml'));
  } finally {
    setGeni(null);
  }
});

test('tenants get their history and an Excel file of it', async () => {
  const r = await api.call('GET', '/v1/tenant/usage/history', { token: tenant });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.days.length >= 1, true);
  assert.ok('totals' in r.body && 'labels' in r.body);
  const bad = await api.call('GET', '/v1/tenant/usage/history?from=2026-12-10&to=2026-12-01', { token: tenant });
  assert.equal(bad.status, 400);

  const res = await fetch(`${api.base}/v1/tenant/usage/history.xlsx`, { headers: { Authorization: `Bearer ${tenant}` } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheetml/);
  assert.match(res.headers.get('content-disposition'), /smeter-47006000001-.*\.xlsx/);
  const files = unzip(Buffer.from(await res.arrayBuffer()));
  assert.ok(files['xl/worksheets/sheet1.xml'].includes('Total used (kWh)'));
});

test('owners get any of their meters’ history and an Excel file of it, not other owners’', async () => {
  const r = await api.call('GET', `/v1/landlord/meters/${METER}/usage/history?from=2026-12-01&to=2026-12-05`, { token: owner });
  assert.equal(r.status, 200, r.text);
  assert.ok(Array.isArray(r.body.days));
  const res = await fetch(`${api.base}/v1/landlord/meters/${METER}/usage/history.xlsx`, { headers: { Authorization: `Bearer ${owner}` } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheetml/);

  const other = await api.call('POST', '/v1/auth/landlord/register', {
    body: { fullName: 'Other Owner', email: 'other-hist@example.com', phone: '08035554445', password: 'correct-horse' },
  });
  const denied = await api.call('GET', `/v1/landlord/meters/${METER}/usage/history`, { token: other.body.token });
  assert.equal(denied.status, 404);
});
