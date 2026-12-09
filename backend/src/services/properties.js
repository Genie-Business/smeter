// Properties with several owners.
//
// Each flat (tenant meter) still belongs to one owner: their price, tenants and
// payouts don't change. The property's common meters belong to all its owners
// together. One owner is the main owner (manager_id): they invite the others and
// propose changes to the shared parts (common meters, facility managers, collection
// plans), which take effect once owners holding more than half of the flats approve
// (the main owner's own flats count). A facility manager is not an owner: owners hire
// one to run the building, and they work on every flat in it.
//
// The main owner alone decides where common-meter money goes (the payee): their own
// payout account, a facility manager's, or another bank account. That is where owners'
// shares and any top-up of a common meter settle, and, if they choose, the tenants'
// common-areas levy too (otherwise the levy stays with each flat's owner).
//
// "Owner pays" (and the mixed plan below its occupancy level) with a monthly amount
// splits that amount between the owners by the flats each has on the common meter;
// each owner pays their share, which loads power onto the common meter at once.
import { db, now, tx } from '../db.js';
import { koboToNaira } from '../util/http.js';
import { badRequest, conflict, forbidden, notFound } from '../util/errors.js';
import { notify } from './notifications.js';

const naira = (kobo) => `₦${koboToNaira(kobo).toLocaleString('en-NG')}`;

// ---- Membership -----------------------------------------------------------------------

export async function getProperty(id) {
  const p = Number.isInteger(Number(id)) ? await db().get('SELECT * FROM properties WHERE id = ?', Number(id)) : null;
  if (!p) throw notFound('Property not found');
  return p;
}

/** The property, if this owner is its manager or an active owner in it. */
export async function memberProperty(landlord, id) {
  const p = await getProperty(id);
  const row = await db().get(
    "SELECT id FROM property_owners WHERE property_id = ? AND landlord_id = ? AND status = 'active'",
    p.id, landlord.id,
  );
  if (!row && p.manager_id !== landlord.id) throw notFound('Property not found');
  return p;
}

export async function managedProperty(landlord, id) {
  const p = await memberProperty(landlord, id);
  if (p.manager_id !== landlord.id) throw forbidden('Only the main owner can do that');
  return p;
}

export async function activeOwners(propertyId) {
  return db().all(
    `SELECT l.* FROM property_owners o JOIN landlords l ON l.id = o.landlord_id
     WHERE o.property_id = ? AND o.status = 'active' ORDER BY o.id`,
    propertyId,
  );
}

/** Flats (tenant meters) each active owner has in the property: their voting weight. */
export async function flatWeights(propertyId) {
  const rows = await db().all(
    `SELECT o.landlord_id, COUNT(m.id) AS flats FROM property_owners o
     LEFT JOIN meters m ON m.landlord_id = o.landlord_id AND m.property_id = o.property_id
       AND m.kind = 'tenant' AND m.status != 'removed'
     WHERE o.property_id = ? AND o.status = 'active' GROUP BY o.landlord_id`,
    propertyId,
  );
  return new Map(rows.map((r) => [Number(r.landlord_id), Number(r.flats)]));
}

/** True when more than one owner has to agree on the property's shared parts. */
export async function isShared(propertyId) {
  if (!propertyId) return false;
  const { n } = await db().get("SELECT COUNT(*) AS n FROM property_owners WHERE property_id = ? AND status = 'active'", propertyId);
  return Number(n) > 1;
}

export async function createProperty(landlord, { name, address }) {
  return tx(async () => {
    const p = await db().get(
      'INSERT INTO properties (name, address, manager_id) VALUES (?, ?, ?) RETURNING *',
      name, address, landlord.id,
    );
    await db().run(
      "INSERT INTO property_owners (property_id, landlord_id, email, status, joined_at) VALUES (?, ?, ?, 'active', ?)",
      p.id, landlord.id, landlord.email, now(),
    );
    return p;
  });
}

/** Link exactly these of the owner's tenant meters to the property (others of theirs are unlinked). */
export async function setOwnerFlats(property, landlord, meterIds) {
  const ids = [...new Set(meterIds.map(String))];
  const rows = ids.length
    ? await db().all(
        `SELECT * FROM meters WHERE landlord_id = ? AND kind = 'tenant' AND status != 'removed'
         AND meter_id IN (${ids.map(() => '?').join(',')})`,
        landlord.id, ...ids,
      )
    : [];
  const unknown = ids.filter((id) => !rows.some((r) => r.meter_id === id));
  if (unknown.length) throw badRequest(`These aren't your tenant meters: ${unknown.join(', ')}`);
  const elsewhere = rows.filter((r) => r.property_id && r.property_id !== property.id);
  if (elsewhere.length) throw conflict(`Already in another property: ${elsewhere.map((r) => r.meter_id).join(', ')}`);
  await tx(async () => {
    const leaving = await db().all(
      `SELECT id FROM meters WHERE landlord_id = ? AND property_id = ? AND kind = 'tenant'
       ${ids.length ? `AND meter_id NOT IN (${ids.map(() => '?').join(',')})` : ''}`,
      landlord.id, property.id, ...ids,
    );
    for (const m of leaving) {
      await db().run('UPDATE meters SET property_id = NULL WHERE id = ?', m.id);
      // A flat that leaves the property stops being served by its common meters.
      await db().run(
        `DELETE FROM common_served WHERE meter_id = ? AND common_meter_id IN
           (SELECT id FROM meters WHERE property_id = ? AND kind = 'common')`,
        m.id, property.id,
      );
    }
    for (const m of rows) await db().run('UPDATE meters SET property_id = ? WHERE id = ?', property.id, m.id);
  });
}

/** An owner leaves (or is removed): their flats are unlinked and their votes no longer count. */
export async function removeOwner(property, landlordId) {
  if (property.manager_id === landlordId) throw badRequest('The manager can’t leave their own property');
  await setOwnerFlats(property, { id: landlordId }, []);
  await db().run(
    "UPDATE property_owners SET status = 'removed' WHERE property_id = ? AND landlord_id = ? AND status != 'removed'",
    property.id, landlordId,
  );
  await db().run('DELETE FROM common_owner_dues WHERE landlord_id = ? AND common_meter_id IN (SELECT id FROM meters WHERE property_id = ?)', landlordId, property.id);
  for (const c of await db().all("SELECT * FROM property_changes WHERE property_id = ? AND status = 'pending'", property.id)) {
    await evaluate(c);
  }
}

// ---- Proposals and votes --------------------------------------------------------------

const actions = new Map();

/** Register how an approved change of this kind is applied: fn(payload, { property, manager }). */
export function registerAction(name, fn) {
  actions.set(name, fn);
}

/**
 * Propose a change to the property's shared parts. The manager's proposal carries
 * their vote; a facility manager's doesn't. Returns { change, result } where result
 * is what the action returned if the change was approved at once.
 */
export async function proposeChange({ property, action, payload, summary, proposedBy }) {
  if (!actions.has(action)) throw new Error(`Unknown property change ${action}`);
  const change = await db().get(
    'INSERT INTO property_changes (property_id, action, payload, summary, proposed_by) VALUES (?, ?, ?, ?, ?) RETURNING *',
    property.id, action, JSON.stringify(payload), summary, `${proposedBy.type}:${proposedBy.id}`,
  );
  if (proposedBy.type === 'landlord') {
    await db().run('INSERT INTO property_votes (change_id, landlord_id, approve) VALUES (?, ?, true)', change.id, proposedBy.id);
  }
  const out = await evaluate(change, { immediate: true });
  if (out.change.status === 'pending') {
    const voted = proposedBy.type === 'landlord' ? proposedBy.id : null;
    for (const o of await activeOwners(property.id)) {
      if (o.id === voted) continue;
      await notify({
        recipientType: 'landlord', recipientId: o.id, kind: 'property',
        title: `Approve a change at ${property.name}`,
        body: `${summary}. It takes effect once owners of more than half the flats approve. Open Properties to vote.`,
      });
    }
  }
  return out;
}

export async function vote(change, landlord, approve) {
  if (change.status !== 'pending') throw conflict('That change has already been decided');
  const weights = await flatWeights(change.property_id);
  if (!weights.has(landlord.id)) throw forbidden('Only owners in this property can vote');
  await db().run(
    `INSERT INTO property_votes (change_id, landlord_id, approve) VALUES (?, ?, ?)
     ON CONFLICT (change_id, landlord_id) DO UPDATE SET approve = EXCLUDED.approve, created_at = EXCLUDED.created_at`,
    change.id, landlord.id, approve,
  );
  return evaluate(change);
}

/** Decide a pending change once the flats' majority is reached either way. */
export async function evaluate(change, { immediate = false } = {}) {
  const fresh = await db().get('SELECT * FROM property_changes WHERE id = ?', change.id);
  if (fresh.status !== 'pending') return { change: fresh, result: null };
  const weights = await flatWeights(fresh.property_id);
  const votes = await db().all('SELECT * FROM property_votes WHERE change_id = ?', fresh.id);
  const total = [...weights.values()].reduce((a, b) => a + b, 0);
  let yes = 0;
  let no = 0;
  for (const v of votes) {
    const w = weights.get(Number(v.landlord_id));
    if (w === undefined) continue;
    if (v.approve) yes += w; else no += w;
  }
  const property = await getProperty(fresh.property_id);
  // No flats yet: the manager's approval decides.
  const managerYes = votes.some((v) => Number(v.landlord_id) === property.manager_id && v.approve);
  const managerNo = votes.some((v) => Number(v.landlord_id) === property.manager_id && !v.approve);
  const approved = total > 0 ? yes * 2 > total : managerYes;
  const rejected = total > 0 ? no * 2 >= total : managerNo;
  if (approved) return apply(fresh, property, immediate);
  if (rejected) return { change: await finish(fresh, property, 'rejected'), result: null };
  return { change: fresh, result: null };
}

async function apply(change, property, immediate) {
  const claimed = await db().run("UPDATE property_changes SET status = 'approved', decided_at = ? WHERE id = ? AND status = 'pending'", now(), change.id);
  if (claimed.changes !== 1) return { change: await db().get('SELECT * FROM property_changes WHERE id = ?', change.id), result: null };
  const manager = await db().get('SELECT * FROM landlords WHERE id = ?', property.manager_id);
  let result = null;
  try {
    result = await actions.get(change.action)(JSON.parse(change.payload), { property, manager, change });
  } catch (err) {
    if (immediate) {
      // Decided in the proposer's own request: undo the record and show them the error.
      await db().run('DELETE FROM property_votes WHERE change_id = ?', change.id);
      await db().run('DELETE FROM property_changes WHERE id = ?', change.id);
      throw err;
    }
    await db().run("UPDATE property_changes SET status = 'failed', failure_reason = ? WHERE id = ?", err.message, change.id);
    await notify({
      recipientType: 'landlord', recipientId: property.manager_id, kind: 'property',
      title: 'An approved change couldn’t be made',
      body: `${change.summary}: ${err.message}`,
    });
    return { change: await db().get('SELECT * FROM property_changes WHERE id = ?', change.id), result: null };
  }
  return { change: await finish(change, property, 'approved', true), result };
}

async function finish(change, property, status, alreadySet = false) {
  if (!alreadySet) {
    await db().run('UPDATE property_changes SET status = ?, decided_at = ? WHERE id = ? AND status = \'pending\'', status, now(), change.id);
  }
  const decided = await db().get('SELECT * FROM property_changes WHERE id = ?', change.id);
  // Only worth telling people when it wasn't decided by the proposer alone.
  if (await isShared(property.id)) {
    for (const o of await activeOwners(property.id)) {
      await notify({
        recipientType: 'landlord', recipientId: o.id, kind: 'property',
        title: status === 'approved' ? `Approved at ${property.name}` : `Not approved at ${property.name}`,
        body: change.summary,
      });
    }
  }
  const [type, id] = String(change.proposed_by).split(':');
  if (type === 'fm') {
    await notify({
      recipientType: 'fm', recipientId: id, kind: 'meter',
      title: status === 'approved' ? 'Proposal approved' : 'Proposal not approved',
      body: `The owners ${status === 'approved' ? 'approved' : 'rejected'}: ${change.summary}.`,
    });
  }
  if (status === 'rejected') await onRejected?.(decided);
  return decided;
}

let onRejected = null;
/** Hook for clean-up when a change is rejected (e.g. clearing a displayed proposal). */
export function onChangeRejected(fn) {
  onRejected = fn;
}

export async function changeDto(change, viewer = null) {
  const weights = await flatWeights(change.property_id);
  const votes = await db().all(
    `SELECT v.*, l.full_name FROM property_votes v JOIN landlords l ON l.id = v.landlord_id WHERE v.change_id = ? ORDER BY v.created_at`,
    change.id,
  );
  const total = [...weights.values()].reduce((a, b) => a + b, 0);
  const sum = (ok) => votes.filter((v) => v.approve === ok && weights.has(Number(v.landlord_id)))
    .reduce((a, v) => a + weights.get(Number(v.landlord_id)), 0);
  const [type, id] = String(change.proposed_by).split(':');
  let by = null;
  if (type === 'landlord') by = (await db().get('SELECT full_name FROM landlords WHERE id = ?', Number(id)))?.full_name;
  if (type === 'fm') by = `${(await db().get('SELECT full_name FROM facility_managers WHERE id = ?', Number(id)))?.full_name ?? 'Facility manager'} (facility manager)`;
  const mine = viewer ? votes.find((v) => Number(v.landlord_id) === viewer.id) : null;
  return {
    id: change.id,
    action: change.action,
    summary: change.summary,
    status: change.status,
    failureReason: change.failure_reason ?? null,
    proposedBy: by,
    createdAt: change.created_at,
    decidedAt: change.decided_at ?? null,
    flats: { total, approve: sum(true), reject: sum(false), needed: Math.floor(total / 2) + 1 },
    votes: votes.map((v) => ({ owner: v.full_name, approve: v.approve, flats: weights.get(Number(v.landlord_id)) ?? 0 })),
    myVote: mine ? mine.approve : null,
    canVote: viewer ? weights.has(viewer.id) && change.status === 'pending' : false,
  };
}

// ---- "Owner pays", split by flats ----------------------------------------------------

const addMonth = (iso) => {
  const d = new Date(iso);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString();
};

/** Each owner's share (kobo) of a monthly amount, by the flats they have on this common meter. */
export async function ownerShares(common, monthlyKobo) {
  const rows = await db().all(
    `SELECT m.landlord_id, COUNT(*) AS flats FROM common_served s JOIN meters m ON m.id = s.meter_id
     JOIN property_owners o ON o.property_id = ? AND o.landlord_id = m.landlord_id AND o.status = 'active'
     WHERE s.common_meter_id = ? AND m.status != 'removed' GROUP BY m.landlord_id`,
    common.property_id, common.id,
  );
  const total = rows.reduce((a, r) => a + Number(r.flats), 0);
  if (!total) return [];
  return rows.map((r) => ({ landlordId: Number(r.landlord_id), flats: Number(r.flats), kobo: Math.round((monthlyKobo * Number(r.flats)) / total) }));
}

/** Bill each month that has started; `ownersPay(common)` says whether the owners pay right now. */
export async function accrueOwnerShares(common, ownersPay, nowTs = Date.now()) {
  if (!common?.property_id) return;
  const plan = common.common_plan ? JSON.parse(common.common_plan) : null;
  const monthly = Number(plan?.ownerMonthlyKobo ?? 0);
  if (!(monthly > 0) || !(await ownersPay(common))) return;
  let until = common.owner_billed_until;
  let months = 0;
  if (!until) {
    months = 1;
    until = addMonth(new Date(nowTs).toISOString());
  } else {
    while (new Date(until).getTime() <= nowTs && months < 12) {
      months += 1;
      until = addMonth(until);
    }
  }
  if (!months) return;
  const r = await db().run(
    'UPDATE meters SET owner_billed_until = ? WHERE id = ? AND owner_billed_until IS NOT DISTINCT FROM ?',
    until, common.id, common.owner_billed_until ?? null,
  );
  if (r.changes !== 1) return;
  for (const s of await ownerShares(common, monthly)) {
    const kobo = s.kobo * months;
    if (!kobo) continue;
    await db().run(
      `INSERT INTO common_owner_dues (common_meter_id, landlord_id, due_kobo) VALUES (?, ?, ?)
       ON CONFLICT (common_meter_id, landlord_id) DO UPDATE SET due_kobo = common_owner_dues.due_kobo + EXCLUDED.due_kobo`,
      common.id, s.landlordId, kobo,
    );
    await notify({
      recipientType: 'landlord', recipientId: s.landlordId, kind: 'property',
      title: `${naira(kobo)} due for ${common.common_label || 'common areas'}`,
      body: `Your share for ${s.flats} flat${s.flats === 1 ? '' : 's'} of this month's power for ${common.common_label || `meter ${common.meter_id}`}. Pay it from Properties; it loads onto the common meter at once.`,
    });
  }
}

export async function dueFor(commonId, landlordId) {
  const row = await db().get('SELECT due_kobo FROM common_owner_dues WHERE common_meter_id = ? AND landlord_id = ?', commonId, landlordId);
  return Number(row?.due_kobo ?? 0);
}

/** A paid share: reduce what that owner owes on the common meter. */
export async function applyOwnerSharePayment(p) {
  if (!p.payer_landlord_id) return;
  const common = await db().get('SELECT id FROM meters WHERE meter_id = ?', p.meter_id);
  if (!common) return;
  await db().run(
    'UPDATE common_owner_dues SET due_kobo = GREATEST(0, due_kobo - ?) WHERE common_meter_id = ? AND landlord_id = ?',
    p.amount_kobo, common.id, p.payer_landlord_id,
  );
}

// ---- Where common-meter money goes ---------------------------------------------------------

/**
 * The account a property's common-meter money settles to: { type, ref, label, name }.
 * ref is null when that account isn't ready (no payout account yet). A facility manager
 * who has left falls back to the main owner.
 */
export async function propertyPayee(property) {
  if (property.payee_type === 'fm' && property.payee_fm_id) {
    const fm = await db().get(
      "SELECT * FROM facility_managers WHERE id = ? AND property_id = ? AND status != 'removed'",
      property.payee_fm_id, property.id,
    );
    if (fm) {
      return { type: 'fm', fmId: fm.id, ref: fm.settlement_ref ?? null, name: fm.full_name, label: `${fm.full_name} (facility manager)` };
    }
  }
  if (property.payee_type === 'other' && property.payee_settlement_ref) {
    return {
      type: 'other',
      ref: property.payee_settlement_ref,
      name: property.payee_account_name,
      label: `${property.payee_account_name} (${property.payee_bank_name} ••••${String(property.payee_account_number).slice(-4)})`,
      bankName: property.payee_bank_name,
      accountNumberLast4: String(property.payee_account_number).slice(-4),
    };
  }
  const main = await db().get('SELECT full_name, settlement_ref FROM landlords WHERE id = ?', property.manager_id);
  return { type: 'main_owner', ref: main?.settlement_ref ?? null, name: main?.full_name ?? '', label: `${main?.full_name ?? 'The main owner'} (main owner)` };
}

/** The payee for a common meter in a property (null for an owner's own common meter). */
export async function commonPayee(meter) {
  if (meter?.kind !== 'common' || !meter.property_id) return null;
  return propertyPayee(await getProperty(meter.property_id));
}

/** Where a tenant's levy for this common meter goes, or null when it stays with the flat's owner. */
export async function levyPayee(common) {
  if (!common?.property_id) return null;
  const p = await getProperty(common.property_id);
  if (p.levy_to !== 'payee') return null;
  const payee = await propertyPayee(p);
  return payee.ref ? payee : null; // not ready: the flat's owner keeps it rather than block the tenant
}

export async function payeeDto(property) {
  const p = await propertyPayee(property);
  return {
    type: p.type,
    fmId: p.fmId ?? null,
    label: p.label,
    ready: Boolean(p.ref),
    bankName: p.bankName ?? null,
    accountNumberLast4: p.accountNumberLast4 ?? null,
    levyTo: property.levy_to === 'payee' ? 'payee' : 'flat_owner',
    // A saved other account, offered again when switching back to it.
    otherAccount: property.payee_settlement_ref
      ? { accountName: property.payee_account_name, bankName: property.payee_bank_name, last4: String(property.payee_account_number).slice(-4) }
      : null,
  };
}

// ---- Views -------------------------------------------------------------------------------

export async function propertyDto(property, viewer) {
  const [owners, weights] = await Promise.all([
    db().all(
      `SELECT o.*, l.full_name FROM property_owners o LEFT JOIN landlords l ON l.id = o.landlord_id
       WHERE o.property_id = ? AND o.status != 'removed' ORDER BY o.id`,
      property.id,
    ),
    flatWeights(property.id),
  ]);
  const total = [...weights.values()].reduce((a, b) => a + b, 0);
  return {
    id: property.id,
    name: property.name,
    address: property.address,
    isManager: viewer ? property.manager_id === viewer.id : false,
    managerId: property.manager_id,
    payee: await payeeDto(property),
    flats: total,
    owners: owners.map((o) => ({
      id: o.id,
      name: o.full_name ?? null,
      email: o.email,
      status: o.status,
      isManager: o.landlord_id === property.manager_id,
      isMe: viewer ? o.landlord_id === viewer.id : false,
      flats: o.landlord_id ? (weights.get(o.landlord_id) ?? 0) : 0,
    })),
  };
}
