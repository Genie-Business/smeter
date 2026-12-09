// A property with several owners: the manager invites owners, who bring their own
// flats; changes to the shared parts need owners holding most of the flats; the levy
// stays with each flat's owner while its token goes to the facility manager; "owner
// pays" is split by flats as monthly shares that load power onto the common meter.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { completeOwnerSetup, startServer } from './helpers.js';

const { db } = await import('../src/db.js');
const { accrueAllOwnerShares } = await import('../src/services/facility.js');
const { sentEmails } = await import('../src/providers/email.js');
const { resetRateLimits } = await import('../src/util/rateLimit.js');
const { hashPassword } = await import('../src/auth/password.js');

const COMMON = '47007000099';
let api;
const owners = {}; // a: manager (2 flats), b: 3 flats, c: 1 flat
const ids = {};
let propertyId;
let fm;

async function register(key, name, email, phone, flats) {
  const reg = await api.call('POST', '/v1/auth/landlord/register', { body: { fullName: name, email, phone, password: 'correct-horse' } });
  assert.equal(reg.status, 201, reg.text);
  owners[key] = reg.body.token;
  ids[key] = (await completeOwnerSetup(api, owners[key], { unitPrice: 250 })).id;
  for (const meterId of flats) {
    const add = await api.call('POST', '/v1/landlord/meters', {
      token: owners[key], body: { meterId, address: 'Palm Court, Lekki', apartment: meterId.slice(-2), tenantPhone: `0802${meterId.slice(-7)}`, tenantEmail: `t${meterId}@palm.test` },
    });
    assert.equal(add.status, 201, add.text);
  }
}

const flatsOf = { a: ['47007000011', '47007000012'], b: ['47007000021', '47007000022', '47007000023'], c: ['47007000031'] };

async function pay(url) {
  const res = await api.call('POST', new URL(url).pathname, { form: { outcome: 'success' }, redirect: 'manual' });
  assert.equal(res.status, 303);
  await api.call('GET', res.headers.get('location'));
}

const detail = async (key) => (await api.call('GET', `/v1/landlord/properties/${propertyId}`, { token: owners[key] })).body;
const pendingChange = async (key) => (await detail(key)).changes.find((c) => c.status === 'pending');
const voteOn = (key, change, approve) => api.call('POST', `/v1/landlord/properties/${propertyId}/changes/${change.id}/vote`, { token: owners[key], body: { approve } });

before(async () => {
  api = await startServer();
  await register('a', 'Ada Manager', 'ada@palm.test', '08031110001', flatsOf.a);
  await register('b', 'Bola Owner', 'bola@palm.test', '08031110002', flatsOf.b);
  await register('c', 'Chidi Owner', 'chidi@palm.test', '08031110003', flatsOf.c);
});
after(() => api.close());

test('the manager creates a property and invites owners, who join with their own flats', async () => {
  const created = await api.call('POST', '/v1/landlord/properties', {
    token: owners.a, body: { name: 'Palm Court', address: 'Palm Court, Lekki', meterIds: flatsOf.a },
  });
  assert.equal(created.status, 201, created.text);
  propertyId = created.body.property.id;
  assert.equal(created.body.property.isManager, true);

  for (const [key, email] of [['b', 'bola@palm.test'], ['c', 'chidi@palm.test']]) {
    const inv = await api.call('POST', `/v1/landlord/properties/${propertyId}/owners`, { token: owners.a, body: { email } });
    assert.equal(inv.status, 201, inv.text);
    assert.ok(sentEmails.some((m) => m.to === email && m.subject === 'Ada Manager invited you to Palm Court on smeter'));
    const mine = await api.call('GET', '/v1/landlord/properties', { token: owners[key] });
    const invite = mine.body.invites[0];
    assert.equal(invite.propertyName, 'Palm Court');
    // Only the invited owner's own meters can be brought in.
    const wrong = await api.call('POST', `/v1/landlord/properties/invites/${invite.id}/accept`, { token: owners[key], body: { meterIds: flatsOf.a } });
    assert.equal(wrong.status, 400);
    const ok = await api.call('POST', `/v1/landlord/properties/invites/${invite.id}/accept`, { token: owners[key], body: { meterIds: flatsOf[key] } });
    assert.equal(ok.status, 200, ok.text);
  }
  const d = await detail('b');
  assert.equal(d.property.flats, 6);
  assert.deepEqual(d.property.owners.map((o) => o.flats), [2, 3, 1]);
  assert.equal(d.property.isManager, false);
  assert.equal(d.myFlats.length, 3);
  // Outsiders can't see it.
  const reg = await api.call('POST', '/v1/auth/landlord/register', { body: { fullName: 'Out Sider', email: 'out@palm.test', phone: '08031110009', password: 'correct-horse' } });
  assert.equal((await api.call('GET', `/v1/landlord/properties/${propertyId}`, { token: reg.body.token })).status, 404);
});

test('a common meter serving every owner\'s flats is added once owners of most flats approve', async () => {
  const add = await api.call('POST', '/v1/landlord/common-meters', {
    token: owners.a,
    body: { propertyId, meterId: COMMON, address: 'Palm Court, Lekki', label: 'Pool and gate lights', servedMeterIds: [...flatsOf.a, ...flatsOf.b, ...flatsOf.c] },
  });
  assert.equal(add.status, 202, add.text); // the manager holds 2 of 6 flats
  assert.equal(add.body.change.flats.approve, 2);
  assert.equal(add.body.change.flats.needed, 4);
  assert.equal((await db().get('SELECT id FROM meters WHERE meter_id = ?', COMMON)), undefined);

  const change = await pendingChange('c');
  assert.equal(change.canVote, true);
  // Only the manager can propose changes to shared parts.
  assert.equal((await api.call('PUT', `/v1/landlord/common-meters/${COMMON}/plan`, { token: owners.b, body: { type: 'owner' } })).status, 404);
  const v = await voteOn('b', change, true);
  assert.equal(v.status, 200, v.text);
  assert.equal(v.body.change.status, 'approved');
  const m = await db().get('SELECT * FROM meters WHERE meter_id = ?', COMMON);
  assert.equal(m.property_id, propertyId);
  const d = await detail('c');
  assert.equal(d.commonMeters[0].common.servedMeters.length, 6);
  assert.equal(d.commonMeters[0].common.property.name, 'Palm Court');
  const n = await api.call('GET', '/v1/landlord/notifications', { token: owners.c });
  assert.ok(n.body.data.some((x) => x.title === 'Approved at Palm Court'));
});

test('a facility manager for the property gets tamper codes for every owner\'s flats', async () => {
  const inv = await api.call('POST', '/v1/landlord/facility-managers', {
    token: owners.a, body: { propertyId, fullName: 'Femi Facility', email: 'femi@palm.test', phone: '08031110010' },
  });
  assert.equal(inv.status, 202, inv.text);
  const change = await pendingChange('b');
  // Chidi's 1 flat + Ada's 2 isn't a majority of 6; Bola's 3 more is.
  assert.equal((await voteOn('c', change, true)).body.change.status, 'pending');
  assert.equal((await voteOn('b', change, true)).body.change.status, 'approved');
  const row = await db().get("SELECT * FROM facility_managers WHERE email = 'femi@palm.test'");
  assert.equal(row.property_id, propertyId);
  const code = sentEmails.findLast((x) => x.to === 'femi@palm.test').text.match(/code (\d{6})/)[1];
  resetRateLimits();
  const setup = await api.call('POST', '/v1/auth/fm/setup', { body: { email: 'femi@palm.test', code, password: 'fm-password-1' } });
  assert.equal(setup.status, 200, setup.text);
  fm = setup.body.token;

  const all = await api.call('GET', '/v1/fm/meters', { token: fm });
  assert.equal(all.body.meters.length, 7); // 6 flats from three owners + the common meter
  const t = await api.call('POST', `/v1/fm/meters/${flatsOf.b[0]}/tamper-token`, { token: fm, body: { reason: 'Seal broken during repair' } });
  assert.equal(t.status, 201, t.text);
  // The manager makes the FM responsible for the common meter (another vote).
  await api.call('PATCH', `/v1/landlord/common-meters/${COMMON}`, { token: owners.a, body: { facilityManagerId: row.id } });
  await voteOn('b', await pendingChange('b'), true);
  assert.equal((await db().get('SELECT facility_manager_id FROM meters WHERE meter_id = ?', COMMON)).facility_manager_id, row.id);
});

test('the FM\'s plan proposal is voted on by the owners; rejected, then approved', async () => {
  const prop = await api.call('POST', `/v1/fm/common-meters/${COMMON}/plan`, { token: fm, body: { type: 'levy', levyPerKwh: 20 } });
  assert.equal(prop.status, 200, prop.text);
  let change = await pendingChange('a');
  assert.equal(change.proposedBy, 'Femi Facility (facility manager)');
  assert.equal(change.flats.approve, 0);
  // The manager approves from the meter page (a vote), Bola rejects: 3 of 6 can't pass.
  await api.call('POST', `/v1/landlord/common-meters/${COMMON}/plan/approve`, { token: owners.a });
  assert.equal((await voteOn('b', change, false)).body.change.status, 'rejected');
  let m = await db().get('SELECT * FROM meters WHERE meter_id = ?', COMMON);
  assert.equal(m.common_plan, null);
  assert.equal(m.common_plan_proposed, null);

  await api.call('POST', `/v1/fm/common-meters/${COMMON}/plan`, { token: fm, body: { type: 'levy', levyPerKwh: 20 } });
  change = await pendingChange('b');
  await voteOn('a', change, true);
  assert.equal((await voteOn('b', change, true)).body.change.status, 'approved');
  m = await db().get('SELECT * FROM meters WHERE meter_id = ?', COMMON);
  assert.equal(JSON.parse(m.common_plan).type, 'levy');
  const n = await api.call('GET', '/v1/fm/notifications', { token: fm });
  assert.ok(n.body.data.some((x) => x.title === 'Proposal approved'));
});

test('the levy settles to the flat\'s own owner and its token goes to the facility manager', async () => {
  resetRateLimits();
  const flat = flatsOf.b[1];
  const start = await api.call('POST', '/v1/auth/tenant/start', { body: { meterId: flat } });
  const tenant = (await api.call('POST', '/v1/auth/tenant/verify', { body: { meterId: flat, code: start.body.devCode } })).body.token;
  const buy = await api.call('POST', '/v1/tenant/purchases', { token: tenant, body: { amount: 2000 } });
  assert.equal(buy.status, 201, buy.text);
  assert.equal(buy.body.quote.commonLevy, Math.round(buy.body.quote.units * 20 * 100) / 100); // ₦20 levy per kWh
  await pay(buy.body.authorizationUrl);
  const p = await db().get('SELECT * FROM purchases WHERE reference = ?', buy.body.reference);
  assert.equal(p.landlord_id, ids.b); // Bola gets the power money and the levy
  const v = await db().get('SELECT * FROM common_vends WHERE purchase_reference = ?', buy.body.reference);
  assert.equal(v.status, 'vended');
  const n = await api.call('GET', '/v1/fm/notifications', { token: fm });
  assert.ok(n.body.data.some((x) => x.body.includes('common-areas levy')));
});

test('"owner pays" is split by flats into monthly shares; a paid share loads the common meter', async () => {
  const set = await api.call('PUT', `/v1/landlord/common-meters/${COMMON}/plan`, { token: owners.a, body: { type: 'owner', ownerMonthly: 6000 } });
  assert.equal(set.status, 202, set.text);
  await voteOn('b', await pendingChange('b'), true);
  await accrueAllOwnerShares();
  const d = await detail('b');
  assert.equal(d.commonMeters[0].myDue, 3000); // 3 of 6 flats
  assert.deepEqual(d.commonMeters[0].common.ownerShares.map((s) => s.monthly).sort((x, y) => x - y), [1000, 2000, 3000]);
  await accrueAllOwnerShares(); // not again within the month
  assert.equal((await detail('c')).commonMeters[0].myDue, 1000);

  const share = await api.call('POST', `/v1/landlord/properties/${propertyId}/common-meters/${COMMON}/share`, { token: owners.b, body: {} });
  assert.equal(share.status, 201, share.text);
  await pay(share.body.authorizationUrl);
  const p = await db().get('SELECT * FROM purchases WHERE reference = ?', share.body.reference);
  assert.equal(p.landlord_id, ids.a); // settles to the manager, who pays the shared supply
  assert.equal(p.payer_landlord_id, ids.b);
  assert.equal(p.status, 'vended');
  assert.equal((await detail('b')).commonMeters[0].myDue, 0);
  const got = await api.call('GET', `/v1/landlord/purchases/${share.body.reference}`, { token: owners.b });
  assert.equal(got.status, 200, got.text);
  const fmN = await api.call('GET', '/v1/fm/notifications', { token: fm });
  assert.ok(fmN.body.data.some((x) => x.body.includes("paid by Bola Owner (owner's share)")));
  const bN = await api.call('GET', '/v1/landlord/notifications', { token: owners.b });
  assert.ok(bN.body.data.some((x) => x.title === 'Common meter units bought'));
});

test('without a facility manager the common meter\'s tokens go to every owner; leaving drops an owner\'s flats', async () => {
  await api.call('PATCH', `/v1/landlord/common-meters/${COMMON}`, { token: owners.a, body: { facilityManagerId: null } });
  await voteOn('b', await pendingChange('b'), true);
  const share = await api.call('POST', `/v1/landlord/properties/${propertyId}/common-meters/${COMMON}/share`, { token: owners.c, body: {} });
  await pay(share.body.authorizationUrl);
  for (const key of ['a', 'b', 'c']) {
    const n = await api.call('GET', '/v1/landlord/notifications', { token: owners[key] });
    assert.ok(n.body.data.some((x) => x.body.includes("paid by Chidi Owner (owner's share)")), key);
  }

  const leave = await api.call('POST', `/v1/landlord/properties/${propertyId}/leave`, { token: owners.c });
  assert.equal(leave.status, 200, leave.text);
  const d = await detail('a');
  assert.equal(d.property.flats, 5);
  assert.equal(d.commonMeters[0].common.servedMeters.length, 5);
  assert.equal((await api.call('GET', `/v1/landlord/properties/${propertyId}`, { token: owners.c })).status, 404);
});

test('the admin dashboard shows properties with owners, flats, common meters and decisions', async () => {
  await db().run("INSERT INTO staff (email, name, password_hash, role) VALUES (?, ?, ?, 'editor')", 'ed@palm.test', 'Ed', await hashPassword('editor-password-1'));
  resetRateLimits();
  const staff = (await api.call('POST', '/v1/staff/login', { body: { email: 'ed@palm.test', password: 'editor-password-1' } })).body.token;
  const list = await api.call('GET', '/v1/staff/properties?search=palm', { token: staff });
  assert.equal(list.status, 200, list.text);
  assert.equal(list.body.data[0].managerName, 'Ada Manager');
  assert.equal(list.body.data[0].owners, 2);
  const one = await api.call('GET', `/v1/staff/properties/${propertyId}`, { token: staff });
  assert.equal(one.status, 200, one.text);
  assert.equal(one.body.flats.length, 5);
  assert.equal(one.body.commonMeters[0].meterId, COMMON);
  assert.ok(one.body.changes.some((c) => c.status === 'rejected'));
});

test('the main owner alone decides where common-meter money goes, and whether the levy goes there too', async () => {
  const { payments } = await import('../src/providers/payments.js');
  const splitOf = (ref) => payments().inits.find((i) => i.reference === ref).split;
  const url = `/v1/landlord/properties/${propertyId}/payee`;
  assert.equal((await api.call('PUT', url, { token: owners.b, body: { payee: 'main_owner' } })).status, 403);
  let d = await detail('b');
  assert.equal(d.property.payee.type, 'main_owner');
  assert.equal(d.property.payee.levyTo, 'flat_owner');
  assert.equal(d.commonMeters[0].common.payee.label, 'Ada Manager (main owner)');

  // The facility manager needs a payout account before money can go to them.
  const fmRow = await db().get("SELECT * FROM facility_managers WHERE email = 'femi@palm.test'");
  assert.equal((await api.call('PUT', url, { token: owners.a, body: { payee: 'fm', fmId: fmRow.id } })).status, 409);
  resetRateLimits();
  const bank = await api.call('POST', '/v1/fm/bank/request', { token: fm, body: { bankCode: '058', bankName: 'Guaranty Trust Bank', accountNumber: '5556667778' } });
  assert.equal(bank.status, 200, bank.text);
  assert.equal((await api.call('POST', '/v1/fm/bank/confirm', { token: fm, body: { code: bank.body.devCode } })).status, 200);
  const set = await api.call('PUT', url, { token: owners.a, body: { payee: 'fm', fmId: fmRow.id, levyTo: 'payee' } });
  assert.equal(set.status, 200, set.text); // no vote needed
  assert.equal(set.body.payee.label, 'Femi Facility (facility manager)');
  const bN = await api.call('GET', '/v1/landlord/notifications', { token: owners.b });
  assert.ok(bN.body.data.some((x) => x.title === 'Common-meter money at Palm Court' && x.body.includes('levy goes there too')));

  // An owner's share now settles to the facility manager.
  const share = await api.call('POST', `/v1/landlord/properties/${propertyId}/common-meters/${COMMON}/share`, { token: owners.b, body: { amount: 1000 } });
  assert.equal(share.status, 201, share.text);
  assert.equal(splitOf(share.body.reference).subaccount, 'ACCT_mock7778');
  await pay(share.body.authorizationUrl);
  assert.equal((await db().get('SELECT settled_to FROM purchases WHERE reference = ?', share.body.reference)).settled_to, 'Femi Facility (facility manager)');
  const fmN = await api.call('GET', '/v1/fm/notifications', { token: fm });
  assert.ok(fmN.body.data.some((x) => x.body.includes('will be paid into your payout account')));

  // A tenant's payment is split: power money to the flat's owner, levy to the chosen account.
  await api.call('PUT', `/v1/landlord/common-meters/${COMMON}/plan`, { token: owners.a, body: { type: 'levy', levyPerKwh: 20 } });
  await voteOn('b', await pendingChange('b'), true);
  resetRateLimits();
  const flat = flatsOf.b[1];
  const start = await api.call('POST', '/v1/auth/tenant/start', { body: { meterId: flat } });
  const tenant = (await api.call('POST', '/v1/auth/tenant/verify', { body: { meterId: flat, code: start.body.devCode } })).body.token;
  const buy = await api.call('POST', '/v1/tenant/purchases', { token: tenant, body: { amount: 2000 } });
  assert.equal(buy.status, 201, buy.text);
  const split = splitOf(buy.body.reference);
  assert.equal(split.subaccount, 'ACCT_mock6789'); // Bola's
  assert.deepEqual(split.levy, { subaccount: 'ACCT_mock7778', kobo: Math.round(buy.body.quote.commonLevy * 100) });
  const p = await db().get('SELECT * FROM purchases WHERE reference = ?', buy.body.reference);
  assert.equal(p.levy_settled_to, 'Femi Facility (facility manager)');

  // Another bank account, confirmed with a code sent to the main owner.
  resetRateLimits();
  const other = await api.call('POST', `${url}/bank/request`, { token: owners.a, body: { bankCode: '057', bankName: 'Zenith Bank', accountNumber: '2223334445' } });
  assert.equal(other.status, 200, other.text);
  assert.ok(sentEmails.some((m) => m.to === 'ada@palm.test' && m.subject.includes('common-meter account code')));
  const ok = await api.call('POST', `${url}/bank/confirm`, { token: owners.a, body: { code: other.body.devCode } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.payee.type, 'other');
  assert.equal(ok.body.payee.label, 'PALM COURT ACCOUNT (Zenith Bank ••••4445)');
  const share2 = await api.call('POST', `/v1/landlord/properties/${propertyId}/common-meters/${COMMON}/share`, { token: owners.b, body: { amount: 500 } });
  assert.equal(splitOf(share2.body.reference).subaccount, 'ACCT_mock4445');

  // Levy back to each flat's owner: one receiver again.
  await api.call('PUT', url, { token: owners.a, body: { levyTo: 'flat_owner' } });
  const buy2 = await api.call('POST', '/v1/tenant/purchases', { token: tenant, body: { amount: 2000 } });
  assert.equal(splitOf(buy2.body.reference).levy, undefined);
  assert.equal(splitOf(buy2.body.reference).subaccount, 'ACCT_mock6789');
});
