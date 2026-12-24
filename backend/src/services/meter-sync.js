// Keeps smeter's view of a meter in step with the head-end:
//  - power switches stay "pending" until the head-end's control task succeeds
//    (and roll back if it fails);
//  - tokens pushed over GPRS are marked delivered, or handed to the tenant to
//    key in when the push fails;
//  - the meter's phase type (single / three-phase / CT) is re-read, since the
//    load-profile queries only return rows for the right one.
// Vercel's cron runs once a day, so these also run when a meter is viewed.
import { db, now } from '../db.js';
import { geni, geniMode } from '../geni/index.js';
import { notify } from './notifications.js';
import { describeMeterEvent, sourceOfEvent } from './meter-events.js';
import { liveReading } from './usage.js';

const PHASE_RECHECK_MS = 24 * 60 * 60 * 1000;
const TASK_RECHECK_MS = 10 * 1000; // absorbs the app's 5s polling
const lastTaskCheck = new Map();

/** Tests: forget recent checks so the next one goes to the head-end. */
export function resetSyncThrottle() {
  lastTaskCheck.clear();
}

function throttled(key) {
  const at = lastTaskCheck.get(key) ?? 0;
  if (Date.now() - at < TASK_RECHECK_MS) return true;
  lastTaskCheck.set(key, Date.now());
  return false;
}

const RELAY_DONE = { disconnect_pending: 'disconnected', reconnect_pending: 'connected' };
const RELAY_UNDO = { disconnect_pending: 'connected', reconnect_pending: 'disconnected' };

/** Settle a pending power switch from its head-end task. Returns the (possibly updated) meter row. */
export async function syncRelay(meter, { force = false } = {}) {
  if (!meter?.relay_task_id || !RELAY_DONE[meter.relay_state]) return meter;
  if (!force && throttled(`relay:${meter.meter_id}`)) return meter;
  let task;
  try {
    task = await geni().taskStatus('control', meter.relay_task_id);
  } catch (err) {
    console.error('[meter-sync] control task check failed', meter.meter_id, err.message);
    return meter;
  }
  if (!task || task.status === 'pending') return meter;
  const disconnect = meter.relay_state === 'disconnect_pending';
  const next = task.status === 'success' ? RELAY_DONE[meter.relay_state] : RELAY_UNDO[meter.relay_state];
  const r = await db().run(
    'UPDATE meters SET relay_state = ?, relay_task_id = NULL, relay_changed_at = ? WHERE id = ? AND relay_task_id = ? AND relay_state = ?',
    next, now(), meter.id, meter.relay_task_id, meter.relay_state,
  );
  if (r.changes !== 1) return db().get('SELECT * FROM meters WHERE id = ?', meter.id); // someone else settled it
  if (task.status === 'success') {
    await notify({
      recipientType: 'tenant', recipientId: meter.meter_id, kind: 'relay',
      title: disconnect ? 'Power disconnected' : 'Power reconnected',
      body: disconnect
        ? 'Your property owner remotely disconnected supply to this meter. Contact them for help.'
        : 'Supply to your meter has been restored.',
      details: disconnect ? 'Your meter won’t supply power, even with units left, until it is reconnected.' : null,
      steps: disconnect
        ? ['Contact your property owner to find out why and to get it reconnected.', 'You’ll get a notification as soon as power is back.']
        : ['Nothing to do: power is flowing again.'],
      action: 'home',
    });
    await notify({
      recipientType: 'landlord', recipientId: meter.landlord_id, kind: 'relay',
      title: disconnect ? 'Meter switched off' : 'Meter switched on',
      body: `Meter ${meter.meter_id} confirmed the ${disconnect ? 'disconnection' : 'reconnection'}.`,
    });
  } else {
    await notify({
      recipientType: 'landlord', recipientId: meter.landlord_id, kind: 'relay',
      title: disconnect ? 'Couldn’t switch the meter off' : 'Couldn’t switch the meter on',
      body: `Meter ${meter.meter_id} didn’t carry out the ${disconnect ? 'disconnection' : 'reconnection'}. Check that it’s powered and online, then try again.`,
    });
  }
  return db().get('SELECT * FROM meters WHERE id = ?', meter.id);
}

/** Re-read the meter's phase type from the head-end (live mode, at most daily). */
export async function syncPhase(meter, { force = false } = {}) {
  if (!meter || geniMode() !== 'live' || meter.delivery_mode === 'manual') return meter;
  const checked = meter.head_end_checked_at ? new Date(meter.head_end_checked_at).getTime() : 0;
  if (!force && Date.now() - checked < PHASE_RECHECK_MS) return meter;
  try {
    const info = await geni().getMeter(meter.meter_id);
    const phase = info ? info.phaseType ?? (info.isThreePhase ? 1 : 0) : meter.is_three_phase;
    await db().run('UPDATE meters SET is_three_phase = ?, head_end_checked_at = ? WHERE id = ?', phase, now(), meter.id);
    return { ...meter, is_three_phase: phase, head_end_checked_at: now() };
  } catch (err) {
    console.error('[meter-sync] meter lookup failed', meter.meter_id, err.message);
    return meter;
  }
}

/** Phase type, any pending power switch, then what the meter itself reports. */
export async function refreshMeter(meter) {
  return syncSupply(await syncRelay(await syncPhase(meter)));
}

/** Confirm (or hand back) tokens pushed over GPRS in the last week. */
export async function syncDeliveries({ meterId = null, limit = 20 } = {}) {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const rows = await db().all(
    `SELECT reference, meter_id, token, delivery_task_id FROM purchases
     WHERE delivery = 'ota_queued' AND delivery_task_id IS NOT NULL AND vended_at >= ?
       ${meterId ? 'AND meter_id = ?' : ''} ORDER BY id DESC LIMIT ?`,
    ...(meterId ? [since, meterId, limit] : [since, limit]),
  );
  for (const p of rows) {
    if (throttled(`token:${p.reference}`)) continue;
    let task;
    try {
      task = await geni().taskStatus('token', p.delivery_task_id);
    } catch (err) {
      console.error('[meter-sync] token task check failed', p.reference, err.message);
      continue;
    }
    if (!task || task.status === 'pending') continue;
    const delivered = task.status === 'success';
    const r = await db().run(
      "UPDATE purchases SET delivery = ?, updated_at = ? WHERE reference = ? AND delivery = 'ota_queued'",
      delivered ? 'ota_delivered' : 'manual', now(), p.reference,
    );
    if (r.changes === 1 && !delivered) {
      await notify({
        recipientType: 'tenant', recipientId: p.meter_id, kind: 'vended',
        title: 'Enter your token on the meter',
        body: `We couldn’t load your units onto the meter automatically. Key in token ${p.token} on the meter or its remote.`,
      });
    }
  }
}

/** Sweeper pass: every pending switch and recent token push. */
export async function syncAll() {
  const pending = await db().all(
    "SELECT * FROM meters WHERE relay_task_id IS NOT NULL AND relay_state IN ('disconnect_pending','reconnect_pending') LIMIT 50",
  );
  for (const m of pending) await syncRelay(m, { force: true });
  await syncDeliveries({ limit: 50 });
  const watched = await db().all(
    "SELECT * FROM meters WHERE status = 'active' AND delivery_mode = 'ota' AND (dual_source OR relay_state = 'disconnected') LIMIT 100",
  );
  for (const m of watched) await syncSupply(m, { force: true });
}

const SUPPLY_RECHECK_MS = 60 * 1000;
// Load that only flows through a closed relay (a little above meter noise).
const flowing = (live) => (live?.amps ?? 0) > 0.05 || (live?.kw ?? 0) > 0.01;

/**
 * Keep smeter in step with what the meter reports itself:
 *  - a meter marked disconnected that is drawing power again (reconnected at
 *    the meter or from the head-end console) is marked connected;
 *  - on a dual-source meter, the latest automatic PO 1 / PO 2 switch event sets
 *    the live power option, and the tenant and owner are told about a change.
 */
export async function syncSupply(meter, { force = false } = {}) {
  if (!meter || meter.delivery_mode === 'manual' || meter.status === 'removed') return meter;
  if (!force && throttled(`supply:${meter.meter_id}`)) return meter;
  let current = meter;
  try {
    current = await syncRelayFromReadings(current);
  } catch (err) {
    console.error('[meter-sync] relay check failed', meter.meter_id, err.message);
  }
  try {
    current = await syncPowerSource(current);
  } catch (err) {
    console.error('[meter-sync] power source check failed', meter.meter_id, err.message);
  }
  return current;
}

async function syncRelayFromReadings(meter) {
  if (meter.relay_state !== 'disconnected' || meter.relay_task_id) return meter;
  // When was it switched off? Older rows only have the notification.
  let since = meter.relay_changed_at;
  if (!since) {
    const n = await db().get(
      "SELECT created_at FROM notifications WHERE recipient_type = 'tenant' AND recipient_id = ? AND kind = 'relay' ORDER BY id DESC LIMIT 1",
      meter.meter_id,
    );
    since = n?.created_at ?? null;
  }
  const live = await liveReading(meter);
  if (!live?.readingAt || !flowing(live)) return meter;
  if (since && Date.parse(live.readingAt) <= Date.parse(since)) return meter;
  const r = await db().run(
    "UPDATE meters SET relay_state = 'connected', relay_changed_at = ? WHERE id = ? AND relay_state = 'disconnected' AND relay_task_id IS NULL",
    now(), meter.id,
  );
  if (r.changes !== 1) return db().get('SELECT * FROM meters WHERE id = ?', meter.id);
  await notify({
    recipientType: 'tenant', recipientId: meter.meter_id, kind: 'relay',
    title: 'Power is on',
    body: 'Your meter is supplying power again.',
    steps: ['Nothing to do: power is flowing.'],
    action: 'home',
  });
  await notify({
    recipientType: 'landlord', recipientId: meter.landlord_id, kind: 'relay',
    title: `Meter ${meter.meter_id} is on again`,
    body: `Meter ${meter.meter_id} is drawing power, so it was reconnected at the meter or from the meter network.`,
    details: 'smeter had it as switched off. The meter’s own readings show power flowing, so it is now shown as on.',
    steps: ['If you want it off, switch it off again from the meter page.'],
    action: 'meter',
  });
  return db().get('SELECT * FROM meters WHERE id = ?', meter.id);
}

async function syncPowerSource(meter) {
  if (!meter.dual_source) return meter;
  const from = new Date(Math.max(Date.now() - 14 * 24 * 60 * 60 * 1000, meter.power_source_at ? Date.parse(meter.power_source_at) : 0));
  const events = await geni().events({ meterId: meter.meter_id, from, to: new Date() });
  const latest = events
    .map((e) => ({ ...e, source: sourceOfEvent(e), ts: Date.parse(new Date(e.at).toISOString()) }))
    .filter((e) => e.source && Number.isFinite(e.ts))
    .sort((a, b) => b.ts - a.ts)[0];
  if (!latest) return meter;
  const at = new Date(latest.ts).toISOString();
  if (meter.power_source_at && Date.parse(meter.power_source_at) >= latest.ts) return meter;
  const r = await db().run(
    'UPDATE meters SET power_source = ?, power_source_at = ? WHERE id = ? AND (power_source_at IS NULL OR power_source_at < ?)',
    latest.source, at, meter.id, at,
  );
  if (r.changes !== 1) return db().get('SELECT * FROM meters WHERE id = ?', meter.id);
  // A switch found late (e.g. the head-end only listed it now) updates the
  // display but isn't announced as news.
  const recent = Date.now() - latest.ts < 3 * 60 * 60 * 1000;
  if (recent && latest.source !== (meter.power_source ?? 'a')) {
    const d = describeMeterEvent(latest, meter);
    await notify({ recipientType: 'tenant', recipientId: meter.meter_id, kind: 'power', ...d });
    await notify({
      recipientType: 'landlord', recipientId: meter.landlord_id, kind: 'power',
      title: `Meter ${meter.meter_id}: ${d.title.toLowerCase()}`,
      body: `Meter ${meter.meter_id} ${d.body.replace(/^Your meter /, '')}`,
      details: d.details,
      steps: ['Nothing to do: the switch is automatic.'],
      action: 'meter',
    });
  }
  return db().get('SELECT * FROM meters WHERE id = ?', meter.id);
}
