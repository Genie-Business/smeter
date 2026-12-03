// Power-option demo: staff start a timed PO 1 → PO 2 switch on a two-option meter.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startServer } from './helpers.js';

const { db } = await import('../src/db.js');
const { geni } = await import('../src/geni/index.js');
const { hashPassword } = await import('../src/auth/password.js');
const { resetRateLimits } = await import('../src/util/rateLimit.js');

const METER = '47003000001';
let api;
let owner;
let staff;
let tenant;

before(async () => {
  api = await startServer();
  const reg = await api.call('POST', '/v1/auth/landlord/register', {
    body: { fullName: 'Demo Owner', email: 'po@example.com', phone: '08035551111', password: 'correct-horse' },
  });
  owner = reg.body.token;
  await db().run(
    `UPDATE landlords SET address = '1 Main St', unit_price_kobo = 20000, bank_verified_at = ?, settlement_ref = 'ACCT_mock' WHERE email = 'po@example.com'`,
    new Date().toISOString(),
  );
  await db().run("INSERT INTO staff (email, name, password_hash, role) VALUES ('ops@smeter.test', 'Ops', ?, 'owner')", await hashPassword('owner-password-1'));
  staff = (await api.call('POST', '/v1/staff/login', { body: { email: 'ops@smeter.test', password: 'owner-password-1' } })).body.token;
  geni().dualSource.add(METER);
  const add = await api.call('POST', '/v1/landlord/meters', {
    token: owner,
    body: { meterId: METER, address: '1 Main St, Yaba', tenantPhone: '08031112222', tenantEmail: 'po-tenant@example.com', dualSource: true },
  });
  assert.equal(add.status, 201, add.text);
  resetRateLimits();
  const start = await api.call('POST', '/v1/auth/tenant/start', { body: { meterId: METER } });
  tenant = (await api.call('POST', '/v1/auth/tenant/verify', { body: { meterId: METER, code: start.body.devCode } })).body.token;
});
after(() => api.close());

const live = async () => (await api.call('GET', '/v1/tenant/live', { token: tenant })).body.power;

test('the two power options are called PO 1 and PO 2 by default', async () => {
  const m = await api.call('GET', `/v1/landlord/meters/${METER}`, { token: owner });
  assert.deepEqual(m.body.meter.sources.map((s) => s.label), ['PO 1', 'PO 2']);
  assert.deepEqual(await live(), { source: 'a', label: 'PO 1', demo: false });
});

test('the demo runs on PO 1, then switches to PO 2 and tells the tenant and owner once', async () => {
  const start = await api.call('POST', `/v1/staff/meters/${METER}/po-demo`, { token: staff, body: { action: 'start' } });
  assert.equal(start.status, 200, start.text);
  const before = await live();
  assert.equal(before.label, 'PO 1');
  assert.equal(before.next, 'PO 2');
  const mins = (new Date(before.switchesAt) - Date.now()) / 60000;
  assert.ok(mins > 4.9 && mins <= 5, `switches in 5 minutes, got ${mins}`);

  // Five minutes later.
  await db().run('UPDATE meters SET po_demo_started_at = ? WHERE meter_id = ?', new Date(Date.now() - 5 * 60000 - 1000).toISOString(), METER);
  const after = await live();
  assert.equal(after.source, 'b');
  assert.equal(after.label, 'PO 2');
  await live(); // a second look doesn't notify again

  const tn = (await api.call('GET', '/v1/tenant/notifications', { token: tenant })).body.data.filter((n) => n.title === 'Switched to PO 2');
  assert.equal(tn.length, 1);
  const on = (await api.call('GET', '/v1/landlord/notifications', { token: owner })).body.data.filter((n) => n.title.includes('switched to PO 2'));
  assert.equal(on.length, 1);
  const detail = await api.call('GET', `/v1/landlord/meters/${METER}`, { token: owner });
  assert.equal(detail.body.meter.power.label, 'PO 2');
});

test('stopping the demo goes back to PO 1; only owners can run it, only on two-option meters', async () => {
  const stop = await api.call('POST', `/v1/staff/meters/${METER}/po-demo`, { token: staff, body: { action: 'stop' } });
  assert.equal(stop.status, 200, stop.text);
  assert.deepEqual(await live(), { source: 'a', label: 'PO 1', demo: false });

  await db().run("INSERT INTO staff (email, name, password_hash, role) VALUES ('ed@smeter.test', 'Ed', ?, 'editor')", await hashPassword('editor-password-1'));
  const editor = (await api.call('POST', '/v1/staff/login', { body: { email: 'ed@smeter.test', password: 'editor-password-1' } })).body.token;
  assert.equal((await api.call('POST', `/v1/staff/meters/${METER}/po-demo`, { token: editor, body: { action: 'start' } })).status, 403);

  await db().run('UPDATE meters SET dual_source = false WHERE meter_id = ?', METER);
  const single = await api.call('POST', `/v1/staff/meters/${METER}/po-demo`, { token: staff, body: { action: 'start' } });
  assert.equal(single.status, 400);
});
