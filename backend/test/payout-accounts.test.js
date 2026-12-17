// Admin warning: payout accounts Paystack hasn't verified (their payouts are held).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { db } from '../src/db.js';
import { resetPayoutAccountCache } from '../src/services/payout-accounts.js';

test('lists owners whose payout accounts Paystack hasn’t verified', async () => {
  const api = await startServer();
  try {
    resetPayoutAccountCache();
    await db().run("INSERT INTO landlords (full_name, email, phone, password_hash, settlement_ref) VALUES ('Verified Owner', 'v@example.com', '+2348000000101', 'x', 'ACCT_mockok01')");
    await db().run("INSERT INTO landlords (full_name, email, phone, password_hash, settlement_ref) VALUES ('Held Owner', 'h@example.com', '+2348000000102', 'x', 'ACCT_unv0002')");
    const { unverifiedPayoutAccounts } = await import('../src/services/payout-accounts.js');
    const r = await unverifiedPayoutAccounts();
    assert.equal(r.checked, 2);
    assert.deepEqual(r.accounts.map((a) => [a.name, a.problem]), [['Held Owner', 'unverified']]);
  } finally {
    await api.close();
  }
});
