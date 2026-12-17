// Payout accounts Paystack hasn't verified yet. Paystack holds payouts to an
// unverified payout account, so owners aren't paid until someone verifies it in
// the Paystack dashboard. Only reads from Paystack.
import { db } from '../db.js';
import { payments } from '../providers/payments.js';

const CACHE_MS = 10 * 60 * 1000;
const cache = new Map(); // ref -> { value, expires }

/** Tests: forget cached statuses. */
export function resetPayoutAccountCache() {
  cache.clear();
}

async function statusOf(ref) {
  const hit = cache.get(ref);
  if (hit && hit.expires > Date.now()) return hit.value;
  let value;
  try {
    value = await payments().settlementAccountStatus(ref);
  } catch (err) {
    value = { error: err.message };
  }
  cache.set(ref, { value, expires: Date.now() + (value.error ? 60 * 1000 : CACHE_MS) });
  return value;
}

/** Every payout account smeter pays into, with who it belongs to. */
async function payoutAccounts() {
  const [owners, fms, properties] = await Promise.all([
    db().all('SELECT id, full_name, phone, settlement_ref FROM landlords WHERE settlement_ref IS NOT NULL'),
    db().all('SELECT id, full_name, phone, settlement_ref FROM facility_managers WHERE settlement_ref IS NOT NULL'),
    db().all('SELECT id, name, payee_account_name, payee_settlement_ref FROM properties WHERE payee_settlement_ref IS NOT NULL'),
  ]);
  return [
    ...owners.map((o) => ({ type: 'owner', id: o.id, name: o.full_name, phone: o.phone, ref: o.settlement_ref })),
    ...fms.map((f) => ({ type: 'facility_manager', id: f.id, name: f.full_name, phone: f.phone, ref: f.settlement_ref })),
    ...properties.map((p) => ({ type: 'property', id: p.id, name: `${p.payee_account_name || 'Payout account'} (for ${p.name})`, phone: null, ref: p.payee_settlement_ref })),
  ];
}

/** Payout accounts that are unverified, inactive, or couldn't be checked. */
export async function unverifiedPayoutAccounts() {
  const accounts = await payoutAccounts();
  const out = [];
  // A few at a time: Paystack rate-limits bursts.
  for (let i = 0; i < accounts.length; i += 5) {
    const batch = accounts.slice(i, i + 5);
    const statuses = await Promise.all(batch.map((a) => statusOf(a.ref)));
    batch.forEach((a, j) => {
      const s = statuses[j];
      if (s.error) out.push({ ...a, problem: 'unchecked', detail: s.error });
      else if (!s.active) out.push({ ...a, problem: 'inactive', bank: s.bank });
      else if (!s.verified) out.push({ ...a, problem: 'unverified', bank: s.bank });
    });
  }
  return { checked: accounts.length, accounts: out };
}
