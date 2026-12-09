// Service tokens and meter settings that staff issue from the admin dashboard:
//  - clear tamper: clears the meter's tamper alarm;
//  - clear credit (PO 1 or PO 2): wipes the credit left on that register;
//  - power limit: caps the load the meter allows, in watts;
//  - setting tasks: write one meter setting over GPRS by its protocol id.
// Tokens can also be sent to the meter over GPRS (a token task), whose outcome
// is followed up like a tenant's token push.
import { config } from '../config.js';
import { db, now } from '../db.js';
import { asUpstream } from '../geni/client.js';
import { geni, geniMode, refreshGeni } from '../geni/index.js';
import { badRequest, notFound, upstream } from '../util/errors.js';
import { notify } from './notifications.js';

export const SERVICE_KINDS = ['clear_tamper', 'clear_credit', 'clear_credit_s2', 'power_limit'];

const LABELS = {
  clear_tamper: 'Clear tamper',
  clear_credit: 'Clear credit (PO 1)',
  clear_credit_s2: 'Clear credit (PO 2)',
  power_limit: 'Power limit',
};

export const serviceTokenDto = (t) => ({
  id: t.id,
  kind: t.kind ?? 'clear_tamper',
  kindLabel: LABELS[t.kind ?? 'clear_tamper'],
  meterId: t.meter_id,
  token: t.token,
  receiptId: t.receipt_id,
  maximumPower: t.max_power_w ?? null,
  reason: t.reason,
  delivery: t.delivery ?? 'manual',
  by: t.staff_name ?? (t.fm_name ? `${t.fm_name} (facility manager)` : null),
  createdAt: t.created_at,
});

async function requireHeadEnd(what) {
  await refreshGeni();
  if (config.isProduction && geniMode() !== 'live') {
    throw upstream(`The meter head-end isn’t connected, so ${what} can’t be done right now.`);
  }
}

/** The head-end customer a meter is billed under (needed to send it a task). */
async function customerOf(meterId) {
  const m = await db().get("SELECT customer_id FROM meters WHERE meter_id = ? AND status != 'removed'", meterId);
  if (m?.customer_id) return m.customer_id;
  const account = await geni().getAccount(meterId);
  if (!account?.customerId) throw badRequest('That meter has no account on the head-end, so it can’t be sent anything.');
  return account.customerId;
}

/** Issue a service token on the head-end, log it, optionally send it to the meter. */
export async function issueServiceToken({ kind, meterId, reason, maximumPower, sendToMeter, staff = null, fm = null }) {
  await requireHeadEnd('service tokens');
  let minted;
  let taskId = null;
  try {
    if (!(await geni().getMeter(meterId))) throw notFound('That meter isn’t on the metering platform. Check the number.');
    if (kind === 'clear_tamper') minted = await geni().clearTamperToken(meterId);
    else if (kind === 'clear_credit') minted = await geni().clearCreditToken(meterId, 'a');
    else if (kind === 'clear_credit_s2') minted = await geni().clearCreditToken(meterId, 'b');
    else minted = await geni().powerLimitToken(meterId, maximumPower);
    if (sendToMeter) {
      ({ taskId } = await geni().pushToken({ customerId: await customerOf(meterId), meterId, token: minted.token }));
    }
  } catch (err) {
    throw asUpstream(err);
  }
  const row = await db().get(
    `INSERT INTO tamper_tokens (meter_id, token, receipt_id, reason, staff_id, fm_id, kind, max_power_w, task_id, delivery)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    meterId, minted.token, minted.receiptId, reason, staff?.id ?? null, fm?.id ?? null, kind,
    kind === 'power_limit' ? Math.round(maximumPower) : null, taskId, taskId ? 'ota_queued' : 'manual',
  );
  const meter = await db().get("SELECT landlord_id FROM meters WHERE meter_id = ? AND status != 'removed'", meterId);
  if (meter) {
    const what = {
      clear_tamper: 'to clear the tamper alarm',
      clear_credit: 'to clear the credit on PO 1',
      clear_credit_s2: 'to clear the credit on PO 2',
      power_limit: `to limit the load to ${(maximumPower / 1000).toLocaleString('en-NG', { maximumFractionDigits: 2 })} kW`,
    }[kind];
    await notify({
      recipientType: 'landlord', recipientId: meter.landlord_id, kind: 'tamper',
      title: kind === 'clear_tamper' ? 'Tamper token issued' : `${LABELS[kind]} token issued`,
      body: `${fm ? `Your facility manager ${fm.full_name}` : 'The smeter team'} issued a token ${what} on meter ${meterId}. ${taskId ? 'It is being sent to the meter.' : 'Enter it on the meter to apply it.'}`,
    });
  }
  return serviceTokenDto({ ...row, staff_name: staff?.name ?? null, fm_name: fm?.full_name ?? null });
}

/** Settle tokens sent over GPRS that the head-end has finished with. */
async function syncServiceTokenDeliveries(rows) {
  for (const t of rows.filter((r) => r.delivery === 'ota_queued' && r.task_id)) {
    try {
      const task = await geni().taskStatus('token', t.task_id);
      if (!task || task.status === 'pending') continue;
      const delivery = task.status === 'success' ? 'ota_delivered' : 'ota_failed';
      await db().run("UPDATE tamper_tokens SET delivery = ? WHERE id = ? AND delivery = 'ota_queued'", delivery, t.id);
      t.delivery = delivery;
    } catch (err) {
      console.error('[service-tokens] task check failed', t.id, err.message);
    }
  }
}

export async function listServiceTokens({ meterId = null, kind = null, meterIds = null, fmId = null } = {}) {
  const where = [];
  const args = [];
  if (meterId) { where.push('t.meter_id = ?'); args.push(meterId); }
  if (meterIds) {
    if (!meterIds.length) return [];
    where.push(`t.meter_id IN (${meterIds.map(() => '?').join(',')})`);
    args.push(...meterIds);
  }
  if (kind) { where.push('t.kind = ?'); args.push(kind); }
  if (fmId) { where.push('t.fm_id = ?'); args.push(fmId); }
  const rows = await db().all(
    `SELECT t.*, s.name AS staff_name, f.full_name AS fm_name FROM tamper_tokens t
     LEFT JOIN staff s ON s.id = t.staff_id LEFT JOIN facility_managers f ON f.id = t.fm_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.id DESC LIMIT 100`,
    ...args,
  );
  await syncServiceTokenDeliveries(rows);
  return rows.map(serviceTokenDto);
}

/** Every kind of token the head-end has on record for one meter. */
export async function headEndTokenRecords(meterId) {
  await requireHeadEnd('head-end records');
  const kinds = ['credit', 'credit_s2', 'clear_credit', 'clear_tamper', 'power_limit'];
  const out = {};
  await Promise.all(kinds.map(async (k) => {
    try {
      out[k] = await geni().tokenRecords(k, meterId, { pageSize: 20 });
    } catch (err) {
      out[k] = { error: err.message };
    }
  }));
  return out;
}

// ---- Setting tasks ----------------------------------------------------------------

const settingDto = (t) => ({
  id: t.id,
  meterId: t.meter_id,
  protocolId: t.protocol_id,
  data: t.data,
  reason: t.reason,
  status: t.status,
  by: t.staff_name ?? null,
  createdAt: t.created_at,
  updatedAt: t.updated_at ?? null,
});

export async function sendSettingTask({ meterId, protocolId, data, reason, staff }) {
  await requireHeadEnd('meter settings');
  let taskId;
  try {
    if (!(await geni().getMeter(meterId))) throw notFound('That meter isn’t on the metering platform. Check the number.');
    ({ taskId } = await geni().settingTask({ customerId: await customerOf(meterId), meterId, protocolId, data }));
  } catch (err) {
    throw asUpstream(err);
  }
  const row = await db().get(
    `INSERT INTO setting_tasks (meter_id, protocol_id, data, reason, task_id, staff_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
    meterId, protocolId, data ?? '', reason, taskId, staff.id,
  );
  return settingDto({ ...row, staff_name: staff.name });
}

export async function listSettingTasks(meterId) {
  const rows = await db().all(
    `SELECT t.*, s.name AS staff_name FROM setting_tasks t LEFT JOIN staff s ON s.id = t.staff_id
     WHERE t.meter_id = ? ORDER BY t.id DESC LIMIT 50`,
    meterId,
  );
  for (const t of rows.filter((r) => r.status === 'pending' && r.task_id)) {
    try {
      const task = await geni().taskStatus('setting', t.task_id);
      if (!task || task.status === 'pending') continue;
      await db().run("UPDATE setting_tasks SET status = ?, updated_at = ? WHERE id = ? AND status = 'pending'", task.status, now(), t.id);
      t.status = task.status;
      t.updated_at = now();
    } catch (err) {
      console.error('[setting-tasks] task check failed', t.id, err.message);
    }
  }
  return rows.map(settingDto);
}
