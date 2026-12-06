// Service tokens (clear credit PO 1 / PO 2, power limit), head-end token records,
// meter setting tasks, and PO 2 receipt lookups.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { completeOwnerSetup, startServer } from './helpers.js';

const { db } = await import('../src/db.js');
const { geni } = await import('../src/geni/index.js');
const { hashPassword } = await import('../src/auth/password.js');
const { GeniClient } = await import('../src/geni/client.js');

const METER = '47004000001';
let api;
let staff;
let editor;
let owner;

before(async () => {
  api = await startServer();
  await db().run("INSERT INTO staff (email, name, password_hash, role) VALUES ('ops@smeter.test', 'Ops', ?, 'owner')", await hashPassword('owner-password-1'));
  await db().run("INSERT INTO staff (email, name, password_hash, role) VALUES ('ed@smeter.test', 'Ed', ?, 'editor')", await hashPassword('editor-password-1'));
  staff = (await api.call('POST', '/v1/staff/login', { body: { email: 'ops@smeter.test', password: 'owner-password-1' } })).body.token;
  editor = (await api.call('POST', '/v1/staff/login', { body: { email: 'ed@smeter.test', password: 'editor-password-1' } })).body.token;
  const reg = await api.call('POST', '/v1/auth/landlord/register', {
    body: { fullName: 'Token Owner', email: 'tok@example.com', phone: '08035552222', password: 'correct-horse' },
  });
  owner = reg.body.token;
  await completeOwnerSetup(api, owner);
  const add = await api.call('POST', '/v1/landlord/meters', {
    token: owner, body: { meterId: METER, address: '2 Token Road, Yaba', tenantPhone: '08025552222', tenantEmail: 'tok-tenant@example.com' },
  });
  assert.equal(add.status, 201, add.text);
});
after(() => api.close());

const issue = (body, token = staff) => api.call('POST', '/v1/staff/service-tokens', { token, body });

test('clear-credit (PO 1 and PO 2) and power-limit tokens: owners only, logged, owner told', async () => {
  assert.equal((await issue({ kind: 'clear_credit', meterId: METER, reason: 'Tenant moving out' }, editor)).status, 403);
  assert.equal((await issue({ kind: 'power_limit', meterId: METER, reason: 'Cap the load' })).status, 400); // no watts

  const c1 = await issue({ kind: 'clear_credit', meterId: METER, reason: 'Tenant moving out' });
  assert.equal(c1.status, 201, c1.text);
  assert.match(c1.body.serviceToken.token, /^\d{20}$/);
  assert.equal(c1.body.serviceToken.kindLabel, 'Clear credit (PO 1)');
  assert.equal(c1.body.serviceToken.delivery, 'manual');

  const c2 = await issue({ kind: 'clear_credit_s2', meterId: METER, reason: 'Reset PO 2' });
  assert.equal(c2.body.serviceToken.kindLabel, 'Clear credit (PO 2)');

  const pl = await issue({ kind: 'power_limit', meterId: METER, reason: 'Limit to 5 kW', maximumPower: 5000 });
  assert.equal(pl.status, 201, pl.text);
  assert.equal(pl.body.serviceToken.maximumPower, 5000);
  assert.deepEqual(geni().issued.map((t) => [t.kind, t.maximumPower ?? null]),
    [['clear_credit', null], ['clear_credit_s2', null], ['power_limit', 5000]]);

  const list = await api.call('GET', `/v1/staff/service-tokens?meterId=${METER}`, { token: editor });
  assert.deepEqual(list.body.data.map((t) => t.kind), ['power_limit', 'clear_credit_s2', 'clear_credit']);
  const only = await api.call('GET', `/v1/staff/service-tokens?kind=power_limit`, { token: editor });
  assert.equal(only.body.data.length, 1);

  const n = (await api.call('GET', '/v1/landlord/notifications', { token: owner })).body.data.map((x) => x.title);
  assert.ok(n.includes('Clear credit (PO 1) token issued'));
  assert.ok(n.includes('Power limit token issued'));
});

test('a service token can be sent to the meter over GPRS, and its delivery is followed up', async () => {
  const sent = await issue({ kind: 'power_limit', meterId: METER, reason: 'Limit over GPRS', maximumPower: 3000, sendToMeter: true });
  assert.equal(sent.status, 201, sent.text);
  assert.equal(sent.body.serviceToken.delivery, 'ota_queued');
  const task = geni().tasks.at(-1);
  assert.equal(task.kind, 'token');
  assert.equal(task.token, sent.body.serviceToken.token);
  const list = await api.call('GET', `/v1/staff/service-tokens?meterId=${METER}`, { token: staff });
  assert.equal(list.body.data[0].delivery, 'ota_delivered'); // the meter confirmed it
});

test('the old tamper routes still work as a kind of service token', async () => {
  const t = await api.call('POST', '/v1/staff/tamper-tokens', { token: staff, body: { meterId: METER, reason: 'Cover opened' } });
  assert.equal(t.status, 201, t.text);
  assert.equal(t.body.tamperToken.kind, 'clear_tamper');
  const list = await api.call('GET', `/v1/staff/tamper-tokens?meterId=${METER}`, { token: editor });
  assert.deepEqual(list.body.data.map((x) => x.kind), ['clear_tamper']);
});

test('head-end token records for a meter, by kind', async () => {
  const r = await api.call('GET', `/v1/staff/meters/${METER}/head-end-tokens`, { token: editor });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.body.records).sort(), ['clear_credit', 'clear_tamper', 'credit', 'credit_s2', 'power_limit']);
  assert.equal(r.body.records.clear_credit.length, 2); // PO 1 and PO 2
  assert.equal(r.body.records.power_limit.length, 2);
  assert.equal(r.body.records.power_limit[0].maximumPower, 3000);
});

test('meter setting tasks: owners send them by protocol id, status is followed up', async () => {
  const bad = await api.call('POST', `/v1/staff/meters/${METER}/setting-tasks`, { token: editor, body: { protocolId: 40001, data: '23000', reason: 'Raise threshold' } });
  assert.equal(bad.status, 403);
  const sent = await api.call('POST', `/v1/staff/meters/${METER}/setting-tasks`, { token: staff, body: { protocolId: 40001, data: '23000', reason: 'Raise threshold' } });
  assert.equal(sent.status, 201, sent.text);
  assert.equal(sent.body.settingTask.status, 'pending');
  const t = geni().tasks.at(-1);
  assert.deepEqual([t.kind, t.protocolId, t.data], ['setting', 40001, '23000']);
  const list = await api.call('GET', `/v1/staff/meters/${METER}/setting-tasks`, { token: editor });
  assert.equal(list.body.data[0].status, 'success');
});

test('client: the request shapes the head-end collection documents', async () => {
  const sent = [];
  const c = new GeniClient({ baseUrl: 'http://h', company: 'Geni', userId: 'u', password: 'p', authorizationPassword: 'a', successCodes: [0], timeoutMs: 1000 },
    async (url, init) => {
      const path = new URL(url).pathname;
      if (path === '/API/User/Login') return new Response(JSON.stringify({ code: 0, result: { token: 'x' } }));
      sent.push({ path, body: JSON.parse(init.body) });
      const result = /Record/.test(path)
        ? { data: [{ meterId: '473', receiptId: 9, token: '1111 2222 3333 4444 5555', createDate: '2026-12-06 10:00:00' }] }
        : /SettingTask/.test(path) ? [{ id: 77 }] : { receiptId: 5, token: '9999 8888 7777 6666 5555' };
      return new Response(JSON.stringify({ code: 0, result }));
    });
  assert.deepEqual(await c.clearCreditToken('473', 'b'), { token: '99998888777766665555', receiptId: '5' });
  await c.powerLimitToken('473', 5000);
  assert.deepEqual(await c.settingTask({ customerId: 'C1', meterId: '473', protocolId: 40001, data: 23000 }), { taskId: '77' });
  const recs = await c.tokenRecords('credit_s2', '473');
  assert.equal(recs[0].token, '11112222333344445555');
  // A PO 2 vend whose receipt id comes back as 0 is looked up in the S2 records.
  assert.equal(await c.findReceiptId({ meterId: '473', token: '1111 2222 3333 4444 5555', source: 'b' }), '9');
  assert.deepEqual(sent.map((s) => s.path), [
    '/API/Token/ClearCreditS2Token/Generate',
    '/API/Token/SetMaximumPowerLimitToken/Generate',
    '/API/RemoteMeterTask/CreateSettingTask',
    '/API/Token/CreditTokenRecordS2/Read',
    '/API/Token/CreditTokenRecordS2/Read',
  ]);
  assert.deepEqual(sent[1].body, { company: 'Geni', meterId: '473', maximumPower: 5000 });
  assert.deepEqual(sent[2].body, [{ company: 'Geni', customerId: 'C1', meterId: '473', protocolId: 40001, data: '23000' }]);
});
