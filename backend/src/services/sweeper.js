// Background reconciliation:
//  - pending payments with no webhook after N minutes are verified directly
//    with the gateway (the "audit alert" path);
//  - paid purchases whose token generation failed are retried;
//  - owner subaccounts made before product tagging get the smeter tag;
//  - GPRS service charges are billed for each month that has started;
//  - pending power switches and GPRS token pushes are confirmed with the head-end.
import { db, now } from '../db.js';
import { refreshGeni } from '../geni/index.js';
import { payments } from '../providers/payments.js';
import { syncAll } from './meter-sync.js';
import { accrueAllFmCharges, accrueAllOwnerShares, retryPendingCommonVends } from './facility.js';
import { accrueAll } from './service-charge.js';
import { paymentParams } from './settings.js';
import { settlePayment, vend } from './vending.js';

export async function sweepOnce() {
  await refreshGeni(); // runs outside API requests (timer / cron)
  const { auditAfterMinutes } = await paymentParams();
  const auditBefore = new Date(Date.now() - auditAfterMinutes * 60 * 1000).toISOString();
  const abandonBefore = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const stale = await db().all(
    `SELECT reference, created_at FROM purchases WHERE status = 'pending' AND created_at < ? ORDER BY id LIMIT 50`,
    auditBefore,
  );
  for (const p of stale) {
    try {
      const after = await settlePayment(p.reference, { source: 'audit' });
      if (after.status === 'pending' && p.created_at < abandonBefore) {
        await db().run(
          `UPDATE purchases SET status = 'abandoned', updated_at = ? WHERE reference = ? AND status = 'pending'`,
          now(), p.reference,
        );
      }
    } catch (err) {
      console.error('[sweeper] audit failed', p.reference, err.message);
    }
  }

  const unvended = await db().all(
    `SELECT reference FROM purchases WHERE status = 'paid' AND updated_at < ? ORDER BY id LIMIT 20`,
    new Date(Date.now() - 60 * 1000).toISOString(),
  );
  for (const p of unvended) {
    try {
      await vend(p.reference);
    } catch (err) {
      console.error('[sweeper] vend retry failed', p.reference, err.message);
    }
  }

  const untagged = await db().all(
    'SELECT id, settlement_ref FROM landlords WHERE settlement_ref IS NOT NULL AND NOT settlement_tagged ORDER BY id LIMIT 20',
  );
  for (const l of untagged) {
    try {
      await payments().tagSettlementAccount(l.settlement_ref);
      await db().run('UPDATE landlords SET settlement_tagged = true WHERE id = ?', l.id);
    } catch (err) {
      console.error('[sweeper] subaccount tag failed', l.settlement_ref, err.message);
    }
  }

  await accrueAll();
  await syncAll();
  await accrueAllFmCharges();
  await accrueAllOwnerShares();
  await retryPendingCommonVends();
}

export function startSweeper(intervalMs = 60 * 1000) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await sweepOnce();
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
