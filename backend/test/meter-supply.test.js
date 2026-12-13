// What the meter reports itself: power back on after a disconnect, and the
// dual-source accessory's automatic PO 1 / PO 2 switches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { db } from '../src/db.js';
import { setGeni } from '../src/geni/index.js';
import { resetSyncThrottle, syncSupply } from '../src/services/meter-sync.js';
import { listNotifications } from '../src/services/notifications.js';
import { activePower } from '../src/services/meter-events.js';

const MIN = 60e3;

function headEnd({ amps = 0, readingAt = new Date(), events = [] } = {}) {
  return {
    async onlineStatus() { return { online: true, lastSeen: new Date().toISOString() }; },
    async instantaneous() {
      return [{ meterId: 'X', currentDate: readingAt.toISOString(), headline: 'Meter status,Phase-A Voltage,Phase-A Current,Phase-A Active Power', data: `OK,230.0,${amps},${Math.round(amps * 230)}` }];
    },
    async loadProfile() { return []; },
    async events() { return events; },
  };
}

async function addMeter(meterId, extra = {}) {
  const l = await db().get(
    "INSERT INTO landlords (full_name, email, phone, password_hash) VALUES ('Owner', ?, ?, 'x') RETURNING id",
    `${meterId}@example.com`, `+234${meterId.slice(-9)}`,
  );
  const cols = { meter_id: meterId, landlord_id: l.id, tenant_phone: '+2348000000000', address: '1 Test Street', status: 'active', ...extra };
  const keys = Object.keys(cols);
  return db().get(`INSERT INTO meters (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING *`, ...Object.values(cols));
}

test('a meter marked off that is drawing power is shown as on again', async () => {
  const api = await startServer();
  try {
    const off = new Date(Date.now() - 60 * MIN).toISOString();
    const m = await addMeter('47300000001', { relay_state: 'disconnected', relay_changed_at: off });

    setGeni(headEnd({ amps: 0, readingAt: new Date(Date.now() - 5 * MIN) }));
    resetSyncThrottle();
    assert.equal((await syncSupply(m)).relay_state, 'disconnected', 'no load: still off');

    setGeni(headEnd({ amps: 1.7, readingAt: new Date(Date.now() - 90 * MIN) }));
    resetSyncThrottle();
    assert.equal((await syncSupply(m, { force: true })).relay_state, 'disconnected', 'load from before the switch-off doesn’t count');
  } finally {
    setGeni(null);
    await api.close();
  }
});

test('load after the switch-off marks the meter on and tells both sides', async () => {
  const api = await startServer();
  try {
    const m = await addMeter('47300000002', { relay_state: 'disconnected', relay_changed_at: new Date(Date.now() - 60 * MIN).toISOString() });
    setGeni(headEnd({ amps: 1.7, readingAt: new Date(Date.now() - 2 * MIN) }));
    resetSyncThrottle();
    const after = await syncSupply(m, { force: true });
    assert.equal(after.relay_state, 'connected');
    const [n] = await listNotifications('tenant', m.meter_id);
    assert.equal(n.title, 'Power is on');
    assert.ok(n.steps.length > 0);
  } finally {
    setGeni(null);
    await api.close();
  }
});

test('the automatic PO switch event sets the live power option', async () => {
  const api = await startServer();
  try {
    const m = await addMeter('47300000003', { dual_source: true });
    assert.equal(activePower(m).source, 'a');
    const t = (min) => new Date(Date.now() - min * MIN).toISOString();
    setGeni(headEnd({ events: [{ at: t(30), code: 23, content: 'Reserved' }, { at: t(20), code: 22, content: 'Reserved' }, { at: t(10), code: 23, content: 'Reserved' }] }));
    resetSyncThrottle();
    const after = await syncSupply(m, { force: true });
    assert.deepEqual([activePower(after).source, activePower(after).label], ['b', 'PO 2']);
    const [n] = await listNotifications('tenant', m.meter_id);
    assert.equal(n.title, 'Switched to PO 2');
    assert.equal(n.action, 'live');
    // Seen once: no repeat notification on the next check.
    resetSyncThrottle();
    await syncSupply(after, { force: true });
    assert.equal((await listNotifications('tenant', m.meter_id)).length, 1);
  } finally {
    setGeni(null);
    await api.close();
  }
});
