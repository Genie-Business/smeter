// Power-option demo: on a meter with two power options (PO 1 and PO 2), staff can
// start a timed demo from the admin dashboard. The meter shows as running on PO 1
// for the set minutes, then as switched to PO 2, and the tenant and owner are told
// once. It only changes what smeter shows; nothing is sent to the meter.
import { db, now } from '../db.js';
import { notify } from './notifications.js';

const MINUTE = 60 * 1000;

/** Which power option is live, or null for a meter with only one. */
export function activePower(meter, at = Date.now()) {
  if (!meter?.dual_source) return null;
  const labelA = meter.source_a_label || 'PO 1';
  const labelB = meter.source_b_label || 'PO 2';
  if (!meter.po_demo_started_at) return { source: 'a', label: labelA, demo: false };
  const switchAt = new Date(meter.po_demo_started_at).getTime() + (meter.po_demo_minutes || 5) * MINUTE;
  const iso = new Date(switchAt).toISOString();
  return at < switchAt
    ? { source: 'a', label: labelA, next: labelB, switchesAt: iso, demo: true }
    : { source: 'b', label: labelB, switchedAt: iso, demo: true };
}

/** Start (or restart) the demo on PO 1, or stop it. */
export async function setPoDemo(meter, { action, minutes = 5 }) {
  if (action === 'start') {
    await db().run(
      'UPDATE meters SET po_demo_started_at = ?, po_demo_minutes = ?, po_demo_switched_at = NULL WHERE id = ?',
      now(), minutes, meter.id,
    );
  } else {
    await db().run('UPDATE meters SET po_demo_started_at = NULL, po_demo_switched_at = NULL WHERE id = ?', meter.id);
  }
  return db().get('SELECT * FROM meters WHERE id = ?', meter.id);
}

/** Once the demo reaches its switch time, tell the tenant and owner (once). */
export async function settlePoDemo(meter) {
  const power = activePower(meter);
  if (!power?.demo || power.source !== 'b' || meter.po_demo_switched_at) return meter;
  const r = await db().run(
    'UPDATE meters SET po_demo_switched_at = ? WHERE id = ? AND po_demo_switched_at IS NULL AND po_demo_started_at = ?',
    now(), meter.id, meter.po_demo_started_at,
  );
  if (r.changes !== 1) return db().get('SELECT * FROM meters WHERE id = ?', meter.id);
  const from = meter.source_a_label || 'PO 1';
  await notify({
    recipientType: 'tenant', recipientId: meter.meter_id, kind: 'power',
    title: `Switched to ${power.label}`,
    body: `Your meter has switched from ${from} to ${power.label}.`,
  });
  await notify({
    recipientType: 'landlord', recipientId: meter.landlord_id, kind: 'power',
    title: `Meter ${meter.meter_id} switched to ${power.label}`,
    body: `Meter ${meter.meter_id} has switched from ${from} to ${power.label}.`,
  });
  return db().get('SELECT * FROM meters WHERE id = ?', meter.id);
}

/** Sweeper: settle every demo that has reached its switch time. */
export async function settleAllPoDemos() {
  const rows = await db().all('SELECT * FROM meters WHERE po_demo_started_at IS NOT NULL AND po_demo_switched_at IS NULL LIMIT 50');
  for (const m of rows) await settlePoDemo(m);
}
