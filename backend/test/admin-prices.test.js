// Admin sets an owner's prices (PO 1 and PO 2) and adds a second power source.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { completeOwnerSetup, startServer } from './helpers.js';

const { db } = await import('../src/db.js');
const { hashPassword } = await import('../src/auth/password.js');

const METER = '47005000001';
let api;
let staff;
let editor;
let owner;
let ownerId;

before(async () => {
  api = await startServer();
  const reg = await api.call('POST', '/v1/auth/landlord/register', {
    body: { fullName: 'Price Owner', email: 'price@example.com', phone: '08035553333', password: 'correct-horse' },
  });
  owner = reg.body.token;
  await completeOwnerSetup(api, owner);
  const add = await api.call('POST', '/v1/landlord/meters', {
    token: owner, body: { meterId: METER, address: '3 Price Road, Yaba', tenantPhone: '08025553333', tenantEmail: 'price-tenant@example.com' },
  });
  assert.equal(add.status, 201, add.text);
  ownerId = (await db().get("SELECT id FROM landlords WHERE email = 'price@example.com'")).id;
  await db().run("INSERT INTO staff (email, name, password_hash, role) VALUES ('ops2@smeter.test', 'Ops', ?, 'owner')", await hashPassword('owner-password-1'));
  await db().run("INSERT INTO staff (email, name, password_hash, role) VALUES ('ed2@smeter.test', 'Ed', ?, 'editor')", await hashPassword('editor-password-1'));
  staff = (await api.call('POST', '/v1/staff/login', { body: { email: 'ops2@smeter.test', password: 'owner-password-1' } })).body.token;
  editor = (await api.call('POST', '/v1/staff/login', { body: { email: 'ed2@smeter.test', password: 'editor-password-1' } })).body.token;
});
after(() => api.close());

test('staff set both prices; the owner is told', async () => {
  const r = await api.call('PUT', `/v1/staff/landlords/${ownerId}/tariff`, { token: staff, body: { unitPrice: 240, unitPriceB: 245 } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.landlord.unitPrice, r.body.landlord.unitPriceB], [240, 245]);
  const notes = await api.call('GET', '/v1/landlord/notifications', { token: owner });
  assert.match(notes.body.data[0].body, /₦240\.00 per kWh for the main supply \(PO 1\) and ₦245\.00 per kWh for the second source \(PO 2\)/);
});

test('the same price rules apply, and editors can’t change prices', async () => {
  const tooHigh = await api.call('PUT', `/v1/staff/landlords/${ownerId}/tariff`, { token: staff, body: { unitPrice: 99999 } });
  assert.equal(tooHigh.status, 400);
  const denied = await api.call('PUT', `/v1/staff/landlords/${ownerId}/tariff`, { token: editor, body: { unitPrice: 250 } });
  assert.equal(denied.status, 403);
});

test('staff add PO 2 to a meter and sell it prepaid at the PO 2 price', async () => {
  const on = await api.call('PATCH', `/v1/staff/meters/${METER}`, { token: staff, body: { dualSource: true, sourceBPrepaid: true } });
  assert.equal(on.status, 200, on.text);
  assert.equal(on.body.meter.dualSource, true);
  assert.equal(on.body.meter.sources[1].prepaid, true);
  const detail = await api.call('GET', `/v1/staff/landlords/${ownerId}`, { token: staff });
  assert.equal(detail.body.meters[0].dualSource, true);
});

test('PO 2 has its own price limit', async () => {
  const set = await api.call('PUT', '/v1/staff/settings/tariff', { token: staff, body: { maxUnitPriceBNaira: 600 } });
  assert.equal(set.status, 200, set.text);
  assert.equal(set.body.settings.maxUnitPriceBNaira, 600);
  // Above PO 1's cap, within PO 2's: allowed for PO 2 only.
  const ok = await api.call('PUT', '/v1/landlord/tariff', { token: owner, body: { unitPriceB: 550 } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.landlord.unitPriceB, 550);
  assert.equal(ok.body.landlord.tariffLimits.maxB, 600);
  assert.equal((await api.call('PUT', '/v1/landlord/tariff', { token: owner, body: { unitPrice: 550 } })).status, 400);
  const over = await api.call('PUT', `/v1/staff/landlords/${ownerId}/tariff`, { token: staff, body: { unitPriceB: 650 } });
  assert.equal(over.status, 400);
  assert.match(over.body.error.message, /second source is ₦600/);
});
