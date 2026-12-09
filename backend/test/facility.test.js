// Facility managers and common meters: invite and sign-in, tamper codes, the four
// collection plans (levy, owner pays, FM service charge, mixed by occupancy).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { completeOwnerSetup, startServer } from './helpers.js';

const { db } = await import('../src/db.js');
const { geni } = await import('../src/geni/index.js');
const { payments } = await import('../src/providers/payments.js');
const { sentEmails } = await import('../src/providers/email.js');
const { resetRateLimits } = await import('../src/util/rateLimit.js');
const { hashPassword } = await import('../src/auth/password.js');

const FLAT_A = '47006000001';
const FLAT_B = '47006000002';
const COMMON = '47006000099';
let api;
let owner;
let fm;
let fmId;
let tenantA;

before(async () => {
  api = await startServer();
  const reg = await api.call('POST', '/v1/auth/landlord/register', {
    body: { fullName: 'Estate Owner', email: 'estate@example.com', phone: '08035554444', password: 'correct-horse' },
  });
  owner = reg.body.token;
  await completeOwnerSetup(api, owner, { unitPrice: 250 });
  for (const [meterId, n] of [[FLAT_A, 1], [FLAT_B, 2]]) {
    const add = await api.call('POST', '/v1/landlord/meters', {
      token: owner, body: { meterId, address: '5 Estate Road, Lekki', apartment: String(n), tenantPhone: `0802555444${n}`, tenantEmail: `flat${n}@example.com` },
    });
    assert.equal(add.status, 201, add.text);
  }
  tenantA = await tenantLogin(FLAT_A); // flat A is occupied; flat B's tenant hasn't joined yet
});
after(() => api.close());

async function tenantLogin(meterId) {
  resetRateLimits();
  const start = await api.call('POST', '/v1/auth/tenant/start', { body: { meterId } });
  const verify = await api.call('POST', '/v1/auth/tenant/verify', { body: { meterId, code: start.body.devCode } });
  assert.equal(verify.status, 200, verify.text);
  return verify.body.token;
}

async function pay(url) {
  const res = await api.call('POST', new URL(url).pathname, { form: { outcome: 'success' }, redirect: 'manual' });
  assert.equal(res.status, 303);
  await api.call('GET', res.headers.get('location'));
}

test('the owner invites a facility manager, who sets a password and signs in', async () => {
  const inv = await api.call('POST', '/v1/landlord/facility-managers', {
    token: owner, body: { fullName: 'Femi Adeyemi', email: 'Femi@Example.com', phone: '08031230000' },
  });
  assert.equal(inv.status, 201, inv.text);
  assert.equal(inv.body.facilityManager.status, 'invited');
  fmId = inv.body.facilityManager.id;
  const mail = sentEmails.findLast((m) => m.to === 'femi@example.com');
  assert.equal(mail.subject, 'Estate Owner added you as facility manager on smeter');

  const wrong = await api.call('POST', '/v1/auth/fm/setup', { body: { email: 'femi@example.com', code: '000000', password: 'fm-password-1' } });
  assert.equal(wrong.status, 400);
  const setup = await api.call('POST', '/v1/auth/fm/setup', { body: { email: 'femi@example.com', code: inv.body.devCode, password: 'fm-password-1' } });
  assert.equal(setup.status, 200, setup.text);
  const login = await api.call('POST', '/v1/auth/fm/login', { body: { email: 'femi@example.com', password: 'fm-password-1' } });
  assert.equal(login.status, 200, login.text);
  fm = login.body.token;
  const me = await api.call('GET', '/v1/fm/me', { token: fm });
  assert.equal(me.body.owner.name, 'Estate Owner');
  // FMs can't use the owner's or tenant's API.
  assert.equal((await api.call('GET', '/v1/landlord/me', { token: fm })).status, 403);
});

test('the facility manager gets tamper codes for the owner\'s meters', async () => {
  const t = await api.call('POST', `/v1/fm/meters/${FLAT_A}/tamper-token`, { token: fm, body: { reason: 'Cover opened by electrician', sendToMeter: true } });
  assert.equal(t.status, 201, t.text);
  assert.equal(t.body.tamperToken.delivery, 'ota_queued');
  assert.equal(t.body.tamperToken.by, 'Femi Adeyemi (facility manager)');
  const n = await api.call('GET', '/v1/landlord/notifications', { token: owner });
  assert.match(n.body.data.find((x) => x.title === 'Tamper token issued').body, /facility manager Femi Adeyemi/);
  // Not meters of another owner.
  assert.equal((await api.call('POST', '/v1/fm/meters/47009999999/tamper-token', { token: fm, body: { reason: 'Nope nope' } })).status, 404);
});

test('the owner adds a common meter serving both flats, assigned to the FM', async () => {
  const add = await api.call('POST', '/v1/landlord/common-meters', {
    token: owner,
    body: { meterId: COMMON, address: '5 Estate Road, Lekki', label: 'Pool, security lights and lifts', servedMeterIds: [FLAT_A, FLAT_B], facilityManagerId: fmId },
  });
  assert.equal(add.status, 201, add.text);
  const m = add.body.meter;
  assert.equal(m.kind, 'common');
  assert.equal(m.status, 'active');
  assert.deepEqual(m.common.occupancy, { served: 2, occupied: 1, percent: 50 });
  assert.equal(m.common.plan, null);
  // Common meters have no tenant to sign in.
  const start = await api.call('POST', '/v1/auth/tenant/start', { body: { meterId: COMMON } });
  assert.notEqual(start.status, 200);
  const mine = await api.call('GET', '/v1/fm/common-meters', { token: fm });
  assert.deepEqual(mine.body.commonMeters.map((c) => c.meterId), [COMMON]);
});

test('plan 1: the FM proposes a per-kWh levy, the owner approves, tenant purchases fund the common meter', async () => {
  const prop = await api.call('POST', `/v1/fm/common-meters/${COMMON}/plan`, { token: fm, body: { type: 'levy', levyPerKwh: 20 } });
  assert.equal(prop.status, 200, prop.text);
  assert.equal(prop.body.meter.common.proposedPlan.type, 'levy');
  assert.equal(prop.body.meter.common.plan, null); // not until approved
  const n = await api.call('GET', '/v1/landlord/notifications', { token: owner });
  assert.ok(n.body.data.some((x) => x.title === 'Approve a common meter plan'));
  const ok = await api.call('POST', `/v1/landlord/common-meters/${COMMON}/plan/approve`, { token: owner });
  assert.equal(ok.body.meter.common.plan.levyPerKwh, 20);
  assert.equal(ok.body.meter.common.paidBy, 'tenants (levy)');

  // ₦5,000 at ₦250/kWh = 20 kWh → ₦400 levy on top, all of it the owner's.
  const q = await api.call('POST', '/v1/tenant/quote', { token: tenantA, body: { amount: 5000 } });
  assert.equal(q.body.quote.commonLevy, 400);
  const p = await api.call('POST', '/v1/tenant/purchases', { token: tenantA, body: { amount: 5000 } });
  assert.equal(p.status, 201, p.text);
  await pay(p.body.authorizationUrl);
  const row = await db().get('SELECT * FROM purchases WHERE reference = ?', p.body.reference);
  assert.equal(row.status, 'vended');
  assert.equal(Number(row.common_levy_kobo), 40000);
  assert.equal(Number(row.landlord_net_kobo), 500000 + 40000);
  const cv = await db().get('SELECT * FROM common_vends WHERE purchase_reference = ?', p.body.reference);
  assert.equal(cv.status, 'vended');
  assert.equal(cv.common_meter_id, COMMON);
  assert.equal(Number(cv.amount_kobo), 40000);
  assert.equal(cv.delivery, 'ota_queued'); // sent straight to the common meter
  assert.ok(geni().tasks.some((t) => t.kind === 'token' && t.meterId === COMMON && t.token === cv.token));
  const dash = await api.call('GET', '/v1/tenant/dashboard', { token: tenantA });
  assert.equal(dash.body.facility.levyPerKwh, 20);
});

test('plan 4 (mixed): below the occupancy level the owner pays, at or above it the levy applies', async () => {
  const set = await api.call('PUT', `/v1/landlord/common-meters/${COMMON}/plan`, { token: owner, body: { type: 'mixed', levyPerKwh: 20, thresholdPercent: 60 } });
  assert.equal(set.status, 200, set.text);
  assert.equal(set.body.meter.common.paidBy, 'owner'); // 50% occupied < 60%
  assert.equal((await api.call('POST', '/v1/tenant/quote', { token: tenantA, body: { amount: 5000 } })).body.quote.commonLevy, 0);
  await tenantLogin(FLAT_B); // flat B's tenant joins: 100%
  const m = await api.call('GET', `/v1/landlord/common-meters/${COMMON}`, { token: owner });
  assert.equal(m.body.meter.common.occupancy.percent, 100);
  assert.equal(m.body.meter.common.paidBy, 'tenants (levy)');
  assert.equal((await api.call('POST', '/v1/tenant/quote', { token: tenantA, body: { amount: 5000 } })).body.quote.commonLevy, 400);
});

test('plan 2 (owner pays): no levy; the FM can buy the common meter\'s power, settled to the owner', async () => {
  await api.call('PUT', `/v1/landlord/common-meters/${COMMON}/plan`, { token: owner, body: { type: 'owner' } });
  assert.equal((await api.call('POST', '/v1/tenant/quote', { token: tenantA, body: { amount: 5000 } })).body.quote.commonLevy, 0);
  const buy = await api.call('POST', `/v1/fm/common-meters/${COMMON}/purchases`, { token: fm, body: { amount: 2500 } });
  assert.equal(buy.status, 201, buy.text);
  assert.equal(payments().inits.at(-1).split.subaccount, 'ACCT_mock6789'); // the owner's account
  await pay(buy.authorizationUrl ?? buy.body.authorizationUrl);
  const got = await api.call('GET', `/v1/fm/purchases/${buy.body.reference}`, { token: fm });
  assert.equal(got.body.purchase.status, 'vended');
  const n = await api.call('GET', '/v1/fm/notifications', { token: fm });
  assert.ok(n.body.data.some((x) => x.title.startsWith('Units on the way to') && x.body.includes('bought by the facility manager')));
});

test('plan 3: the FM\'s monthly charge is owed by occupied flats, paid on its own, settled to the FM', async () => {
  resetRateLimits();
  const rq = await api.call('POST', '/v1/fm/bank/request', { token: fm, body: { bankCode: '044', bankName: 'Access Bank', accountNumber: '0987654321' } });
  assert.equal(rq.status, 200, rq.text);
  const cf = await api.call('POST', '/v1/fm/bank/confirm', { token: fm, body: { code: rq.body.devCode } });
  assert.equal(cf.status, 200, cf.text);

  await api.call('PUT', `/v1/landlord/common-meters/${COMMON}/plan`, { token: owner, body: { type: 'fm_charge', fmMonthlyCharge: 2000 } });
  const dash = await api.call('GET', '/v1/tenant/dashboard', { token: tenantA });
  assert.equal(dash.body.facility.fmChargeDue, 2000);
  assert.equal(dash.body.facility.fmChargeMonthly, 2000);
  const pay3 = await api.call('POST', '/v1/tenant/facility-charge', { token: tenantA, body: {} });
  assert.equal(pay3.status, 201, pay3.text);
  assert.equal(pay3.body.amount, 2000);
  const init = payments().inits.at(-1);
  assert.equal(init.split.subaccount, 'ACCT_mock4321'); // the FM's account
  assert.equal(init.split.platformShareKobo, init.amountKobo - 200000); // smeter keeps only the fee
  await pay(pay3.body.authorizationUrl);
  assert.equal((await api.call('GET', '/v1/tenant/dashboard', { token: tenantA })).body.facility.fmChargeDue, 0);
  const n = await api.call('GET', '/v1/fm/notifications', { token: fm });
  assert.ok(n.body.data.some((x) => x.title === '₦2,000 coming to you'));
  // It isn't the owner's money: no owner payment notice for it.
  const on = await api.call('GET', '/v1/landlord/notifications', { token: owner });
  assert.ok(!on.body.data.some((x) => x.kind === 'payment' && /2,0\d\d/.test(x.title) && x.title.includes('coming to you') && /facility/i.test(x.body)));
  assert.equal((await api.call('POST', '/v1/tenant/facility-charge', { token: tenantA, body: {} })).status, 409);
});

test('the admin dashboard lists facility managers with their common meters, codes and charges', async () => {
  await db().run(
    "INSERT INTO staff (email, name, password_hash, role) VALUES (?, ?, ?, 'editor')",
    'viewer@smeter.test', 'Editor', await hashPassword('viewer-password-1'),
  );
  resetRateLimits();
  const login = await api.call('POST', '/v1/staff/login', { body: { email: 'viewer@smeter.test', password: 'viewer-password-1' } });
  assert.equal(login.status, 200, login.text);
  const staff = login.body.token;

  const list = await api.call('GET', '/v1/staff/facility-managers?search=femi', { token: staff });
  assert.equal(list.status, 200, list.text);
  const row = list.body.data.find((f) => f.id === fmId);
  assert.equal(row.landlordName, 'Estate Owner');
  assert.equal(row.commonMeters, 1);
  assert.ok(row.tamperCodes >= 1);

  const one = await api.call('GET', `/v1/staff/facility-managers/${fmId}`, { token: staff });
  assert.equal(one.status, 200, one.text);
  assert.equal(one.body.commonMeters[0].meterId, COMMON);
  assert.equal(one.body.commonMeters[0].common.servedMeters.length, 2);
  assert.ok(one.body.tamperTokens.every((t) => t.by === 'Femi Adeyemi (facility manager)'));
  assert.ok(one.body.purchases.length >= 1);

  const owner = await api.call('GET', `/v1/staff/landlords/${one.body.landlord.id}`, { token: staff });
  assert.equal(owner.body.facilityManagers[0].commonMeters, 1);
  const common = await api.call('GET', `/v1/staff/meters/${COMMON}`, { token: staff });
  assert.equal(common.body.common.facilityManager.fullName, 'Femi Adeyemi');
  const flat = await api.call('GET', `/v1/staff/meters/${FLAT_A}`, { token: staff });
  assert.equal(flat.body.servedBy.meterId, COMMON);

  assert.equal((await api.call('POST', `/v1/staff/facility-managers/${fmId}/resend`, { token: staff })).status, 200);
  // Removing one is for account owners only.
  assert.equal((await api.call('DELETE', `/v1/staff/facility-managers/${fmId}`, { token: staff })).status, 403);
});

test('a removed facility manager can no longer sign in or act', async () => {
  const del = await api.call('DELETE', `/v1/landlord/facility-managers/${fmId}`, { token: owner });
  assert.equal(del.status, 200);
  assert.equal((await api.call('GET', '/v1/fm/me', { token: fm })).status, 401);
  assert.equal((await api.call('POST', '/v1/auth/fm/login', { body: { email: 'femi@example.com', password: 'fm-password-1' } })).status, 401);
  const m = await api.call('GET', `/v1/landlord/common-meters/${COMMON}`, { token: owner });
  assert.equal(m.body.meter.common.facilityManager, null);
});
