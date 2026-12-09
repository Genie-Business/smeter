// Properties with several owners (mounted under /v1/landlord).
//   /properties                     mine (managed or joined) and invites waiting for me
//   /properties/:id                 owners and flats, common meters, my shares, changes
//   /properties/:id/owners          main owner invites an owner by email
//   /properties/invites/:id/accept  accept (or /decline) an invite sent to my email
//   /properties/:id/flats           which of my flats are in the property
//   /properties/:id/changes/:cid/vote
//   /properties/:id/common-meters/:meterId/share   pay my share of the monthly amount
//   /properties/:id/payee           main owner: where common-meter money goes (+ levy)
//   /properties/:id/payee/bank/*    main owner: verify another bank account for it
import { Router } from 'express';
import { z } from 'zod';
import { db, now } from '../db.js';
import { consumeOtp, issueOtp, otpEcho } from '../auth/otp.js';
import { codeEmail, maskEmail, propertyInviteEmail, sendEmail } from '../providers/email.js';
import { payments } from '../providers/payments.js';
import { commonDto } from '../services/facility.js';
import { notify } from '../services/notifications.js';
import {
  changeDto, createProperty, dueFor, getProperty, managedProperty, memberProperty, propertyDto,
  activeOwners, payeeDto, propertyPayee, removeOwner, setOwnerFlats, vote,
} from '../services/properties.js';
import { createPurchase } from '../services/vending.js';
import { badRequest, conflict, forbidden, notFound, upstream } from '../util/errors.js';
import { koboToNaira, nairaToKobo, parse } from '../util/http.js';
import { meterDto } from './dto.js';
import { quoteDto } from './landlord.js';
import { fmDto } from './owner-facility.js';

export const propertyRoutes = Router();

const myEmail = (req) => String(req.landlord.email ?? '').toLowerCase();

propertyRoutes.get('/properties', async (req, res) => {
  const [rows, invites] = await Promise.all([
    db().all(
      `SELECT p.* FROM properties p JOIN property_owners o ON o.property_id = p.id
       WHERE o.landlord_id = ? AND o.status = 'active' ORDER BY p.id`,
      req.landlord.id,
    ),
    db().all(
      `SELECT o.id, p.name, p.address, l.full_name AS manager FROM property_owners o
       JOIN properties p ON p.id = o.property_id JOIN landlords l ON l.id = p.manager_id
       WHERE lower(o.email) = ? AND o.status = 'invited' ORDER BY o.id`,
      myEmail(req),
    ),
  ]);
  const pending = await db().all(
    `SELECT c.property_id, COUNT(*) AS n FROM property_changes c
     WHERE c.status = 'pending' AND NOT EXISTS (SELECT 1 FROM property_votes v WHERE v.change_id = c.id AND v.landlord_id = ?)
     GROUP BY c.property_id`,
    req.landlord.id,
  );
  const waiting = new Map(pending.map((r) => [Number(r.property_id), Number(r.n)]));
  res.json({
    properties: await Promise.all(rows.map(async (p) => ({ ...(await propertyDto(p, req.landlord)), awaitingMyVote: waiting.get(p.id) ?? 0 }))),
    invites: invites.map((i) => ({ id: i.id, propertyName: i.name, address: i.address, manager: i.manager })),
  });
});

propertyRoutes.post('/properties', async (req, res) => {
  const body = parse(z.object({
    name: z.string().trim().min(2, 'Name the property, e.g. Palm Court Estate').max(80),
    address: z.string().trim().min(3, 'Enter the property address').max(240),
    meterIds: z.array(z.string().trim()).max(500).optional().default([]),
  }), req.body);
  const p = await createProperty(req.landlord, body);
  if (body.meterIds.length) await setOwnerFlats(p, req.landlord, body.meterIds);
  res.status(201).json({ property: await propertyDto(p, req.landlord) });
});

propertyRoutes.get('/properties/:id', async (req, res) => {
  const p = await memberProperty(req.landlord, req.params.id);
  const [commons, myFlats, fms, changes, flats] = await Promise.all([
    db().all("SELECT * FROM meters WHERE property_id = ? AND kind = 'common' AND status != 'removed' ORDER BY id", p.id),
    db().all("SELECT * FROM meters WHERE property_id = ? AND landlord_id = ? AND kind = 'tenant' AND status != 'removed' ORDER BY id", p.id, req.landlord.id),
    db().all("SELECT * FROM facility_managers WHERE property_id = ? AND status != 'removed' ORDER BY id", p.id),
    db().all(
      `SELECT * FROM property_changes WHERE property_id = ?
       ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, id DESC LIMIT 30`,
      p.id,
    ),
    db().all(
      `SELECT m.meter_id, m.apartment, m.status, l.full_name FROM meters m JOIN landlords l ON l.id = m.landlord_id
       WHERE m.property_id = ? AND m.kind = 'tenant' AND m.status != 'removed' ORDER BY l.full_name, m.apartment`,
      p.id,
    ),
  ]);
  res.json({
    property: await propertyDto(p, req.landlord),
    myFlats: myFlats.map(meterDto),
    // Every flat in the property (no tenant details): what a common meter can serve.
    flats: flats.map((f) => ({ meterId: f.meter_id, apartment: f.apartment, owner: f.full_name, occupied: f.status === 'active' })),
    commonMeters: await Promise.all(commons.map(async (m) => ({
      ...meterDto(m),
      common: await commonDto(m),
      myDue: koboToNaira(await dueFor(m.id, req.landlord.id)),
    }))),
    facilityManagers: fms.map(fmDto),
    changes: await Promise.all(changes.map((c) => changeDto(c, req.landlord))),
  });
});

propertyRoutes.patch('/properties/:id', async (req, res) => {
  const p = await managedProperty(req.landlord, req.params.id);
  const body = parse(z.object({
    name: z.string().trim().min(2).max(80).optional(),
    address: z.string().trim().min(3).max(240).optional(),
  }), req.body);
  await db().run('UPDATE properties SET name = COALESCE(?, name), address = COALESCE(?, address) WHERE id = ?', body.name ?? null, body.address ?? null, p.id);
  res.json({ property: await propertyDto(await getProperty(p.id), req.landlord) });
});

// ---- Owners ---------------------------------------------------------------------------

propertyRoutes.post('/properties/:id/owners', async (req, res) => {
  const p = await managedProperty(req.landlord, req.params.id);
  const { email } = parse(z.object({ email: z.string().trim().toLowerCase().email('Enter the owner’s email address') }), req.body);
  if (email === myEmail(req)) throw badRequest('You’re already in this property');
  if (await db().get("SELECT id FROM property_owners WHERE property_id = ? AND lower(email) = ? AND status != 'removed'", p.id, email)) {
    throw conflict('That owner is already invited or in this property');
  }
  const row = await db().get('INSERT INTO property_owners (property_id, email) VALUES (?, ?) RETURNING *', p.id, email);
  await sendEmail(propertyInviteEmail({ to: email, managerName: req.landlord.full_name, propertyName: p.name, address: p.address }));
  const existing = await db().get('SELECT id FROM landlords WHERE lower(email) = ? AND deleted_at IS NULL', email);
  if (existing) {
    await notify({
      recipientType: 'landlord', recipientId: existing.id, kind: 'property',
      title: `Join ${p.name}`,
      body: `${req.landlord.full_name} invited you to ${p.name} as a flat owner. Accept it under Profile › Properties.`,
    });
  }
  res.status(201).json({ invite: { id: row.id, email, status: row.status }, sentTo: maskEmail(email) });
});

// Manager cancels an invite or removes an owner (their flats leave the property).
propertyRoutes.delete('/properties/:id/owners/:ownerId', async (req, res) => {
  const p = await managedProperty(req.landlord, req.params.id);
  const row = await db().get("SELECT * FROM property_owners WHERE id = ? AND property_id = ? AND status != 'removed'", Number(req.params.ownerId), p.id);
  if (!row) throw notFound('Owner not found');
  if (row.landlord_id === p.manager_id) throw badRequest('The manager can’t be removed');
  if (row.status === 'invited') {
    await db().run("UPDATE property_owners SET status = 'removed' WHERE id = ?", row.id);
  } else {
    await removeOwner(p, row.landlord_id);
    await notify({
      recipientType: 'landlord', recipientId: row.landlord_id, kind: 'property',
      title: `Removed from ${p.name}`,
      body: `${req.landlord.full_name} removed you from ${p.name}. Your flats are no longer part of it.`,
    });
  }
  res.json({ ok: true });
});

for (const decision of ['accept', 'decline']) {
  propertyRoutes.post(`/properties/invites/:inviteId/${decision}`, async (req, res) => {
    const row = await db().get("SELECT * FROM property_owners WHERE id = ? AND status = 'invited'", Number(req.params.inviteId));
    if (!row || String(row.email).toLowerCase() !== myEmail(req)) throw notFound('Invite not found');
    const p = await getProperty(row.property_id);
    if (decision === 'decline') {
      await db().run("UPDATE property_owners SET status = 'removed' WHERE id = ?", row.id);
      await notify({ recipientType: 'landlord', recipientId: p.manager_id, kind: 'property', title: `Invite declined`, body: `${req.landlord.full_name} declined to join ${p.name}.` });
      return res.json({ ok: true });
    }
    const { meterIds } = parse(z.object({ meterIds: z.array(z.string().trim()).max(500).optional().default([]) }), req.body ?? {});
    if (await db().get("SELECT id FROM property_owners WHERE property_id = ? AND landlord_id = ? AND status = 'active'", p.id, req.landlord.id)) {
      throw conflict('You’re already in this property');
    }
    // Flats first: if one isn't theirs, the invite stays open.
    if (meterIds.length) await setOwnerFlats(p, req.landlord, meterIds);
    await db().run("UPDATE property_owners SET landlord_id = ?, status = 'active', joined_at = ? WHERE id = ?", req.landlord.id, now(), row.id);
    await notify({
      recipientType: 'landlord', recipientId: p.manager_id, kind: 'property',
      title: `${req.landlord.full_name} joined ${p.name}`,
      body: `They added ${meterIds.length} flat${meterIds.length === 1 ? '' : 's'}. Changes to common meters now need owners of more than half the flats.`,
    });
    res.json({ property: await propertyDto(p, req.landlord) });
  });
}

propertyRoutes.post('/properties/:id/leave', async (req, res) => {
  const p = await memberProperty(req.landlord, req.params.id);
  await removeOwner(p, req.landlord.id);
  await notify({ recipientType: 'landlord', recipientId: p.manager_id, kind: 'property', title: `${req.landlord.full_name} left ${p.name}`, body: 'Their flats are no longer part of the property.' });
  res.json({ ok: true });
});

propertyRoutes.put('/properties/:id/flats', async (req, res) => {
  const p = await memberProperty(req.landlord, req.params.id);
  const { meterIds } = parse(z.object({ meterIds: z.array(z.string().trim()).max(500) }), req.body);
  await setOwnerFlats(p, req.landlord, meterIds);
  res.json({ property: await propertyDto(p, req.landlord) });
});

// ---- Votes and shares -------------------------------------------------------------------

propertyRoutes.post('/properties/:id/changes/:changeId/vote', async (req, res) => {
  const p = await memberProperty(req.landlord, req.params.id);
  const change = await db().get('SELECT * FROM property_changes WHERE id = ? AND property_id = ?', Number(req.params.changeId), p.id);
  if (!change) throw notFound('Change not found');
  const { approve } = parse(z.object({ approve: z.boolean() }), req.body);
  const { change: after } = await vote(change, req.landlord, approve);
  res.json({ change: await changeDto(after, req.landlord) });
});

// Pay (some of) my share of a common meter's monthly amount: it loads onto the
// common meter at once and settles to the account the main owner chose for common-meter money.
propertyRoutes.post('/properties/:id/common-meters/:meterId/share', async (req, res) => {
  const p = await memberProperty(req.landlord, req.params.id);
  const common = await db().get(
    "SELECT * FROM meters WHERE meter_id = ? AND property_id = ? AND kind = 'common' AND status != 'removed'",
    String(req.params.meterId), p.id,
  );
  if (!common) throw notFound('Common meter not found');
  const body = parse(z.object({
    amount: z.coerce.number().positive().optional(),
    channel: z.enum(['card', 'bank_transfer', 'ussd']).optional(),
  }), req.body ?? {});
  const due = await dueFor(common.id, req.landlord.id);
  const amountKobo = body.amount ? nairaToKobo(body.amount) : due;
  if (!(amountKobo > 0)) throw badRequest('You have nothing to pay for this common meter right now');
  const holder = await db().get('SELECT * FROM landlords WHERE id = ?', common.landlord_id);
  if (!holder) throw forbidden('This common meter isn’t set up');
  const result = await createPurchase({
    meter: common, landlord: holder, amountKobo, initiatedBy: 'landlord',
    email: req.landlord.email, channel: body.channel, payer: req.landlord,
  });
  res.status(201).json({ reference: result.reference, authorizationUrl: result.authorizationUrl, quote: quoteDto(result.quote) });
});

// ---- Where common-meter money goes (the main owner decides alone) ----------------------

async function tellOwners(p, by, title, body) {
  for (const o of await activeOwners(p.id)) {
    if (o.id !== by.id) await notify({ recipientType: 'landlord', recipientId: o.id, kind: 'property', title, body });
  }
}

propertyRoutes.put('/properties/:id/payee', async (req, res) => {
  const p = await managedProperty(req.landlord, req.params.id);
  const body = parse(z.object({
    payee: z.enum(['main_owner', 'fm', 'other']).optional(),
    fmId: z.coerce.number().int().optional(),
    levyTo: z.enum(['flat_owner', 'payee']).optional(),
  }), req.body);
  const sets = {};
  if (body.payee === 'fm') {
    const fm = await db().get(
      "SELECT * FROM facility_managers WHERE id = ? AND property_id = ? AND status != 'removed'",
      body.fmId ?? -1, p.id,
    );
    if (!fm) throw badRequest('Choose one of this property’s facility managers');
    if (!fm.settlement_ref) throw conflict(`${fm.full_name} hasn’t added a payout account yet. Ask them to add one in the app first.`);
    Object.assign(sets, { payee_type: 'fm', payee_fm_id: fm.id });
  } else if (body.payee === 'other') {
    if (!p.payee_settlement_ref) throw badRequest('Add and confirm the other bank account first');
    Object.assign(sets, { payee_type: 'other', payee_fm_id: null });
  } else if (body.payee === 'main_owner') {
    Object.assign(sets, { payee_type: 'main_owner', payee_fm_id: null });
  }
  if (body.levyTo) sets.levy_to = body.levyTo;
  if (!Object.keys(sets).length) throw badRequest('Nothing to change');
  const cols = Object.keys(sets);
  await db().run(`UPDATE properties SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map((c) => sets[c]), p.id);
  const fresh = await getProperty(p.id);
  const payee = await propertyPayee(fresh);
  const levyLine = fresh.levy_to === 'payee' ? 'The tenants’ common-areas levy goes there too.' : 'The tenants’ common-areas levy stays with each flat’s owner.';
  await tellOwners(fresh, req.landlord, `Common-meter money at ${fresh.name}`, `${req.landlord.full_name} set it to go to ${payee.label}. ${levyLine}`);
  if (payee.type === 'fm' && body.payee === 'fm') {
    await notify({
      recipientType: 'fm', recipientId: payee.fmId, kind: 'property',
      title: 'You now receive common-meter money',
      body: `${fresh.name}: payments for its common meters will be paid into your payout account. Use them to keep the common areas powered.`,
    });
  }
  res.json({ payee: await payeeDto(fresh) });
});

const payeeBank = z.object({
  bankCode: z.string().trim().min(2),
  bankName: z.string().trim().min(2).max(80),
  accountNumber: z.string().trim().regex(/^\d{10}$/, 'Account number must be 10 digits'),
});

// Another bank account (a caretaker, an estate association...): verify its name,
// then confirm with a code sent to the main owner before money can go there.
propertyRoutes.post('/properties/:id/payee/bank/request', async (req, res) => {
  const p = await managedProperty(req.landlord, req.params.id);
  const body = parse(payeeBank, req.body);
  let accountName;
  try {
    const pay = payments();
    ({ accountName } = pay.name === 'mock'
      ? await pay.resolveAccount({ accountNumber: body.accountNumber, bankCode: body.bankCode }, `${p.name} Account`)
      : await pay.resolveAccount({ accountNumber: body.accountNumber, bankCode: body.bankCode }));
  } catch (err) {
    throw badRequest(`Could not verify that account: ${err.message}`);
  }
  const code = await issueOtp({ purpose: 'property_payee', subject: `${req.landlord.id}:${p.id}`, payload: { ...body, accountName } });
  await sendEmail(codeEmail({
    to: req.landlord.email, purpose: 'common-meter account', code,
    detail: `Use it to confirm ${accountName}, ${body.bankName} ••••${body.accountNumber.slice(-4)}, as the account for ${p.name}'s common-meter money.`,
  }));
  res.json({ accountName, sentTo: maskEmail(req.landlord.email), ...otpEcho(code) });
});

propertyRoutes.post('/properties/:id/payee/bank/confirm', async (req, res) => {
  const p = await managedProperty(req.landlord, req.params.id);
  const { code } = parse(z.object({ code: z.string().trim() }), req.body);
  const pending = await consumeOtp({ purpose: 'property_payee', subject: `${req.landlord.id}:${p.id}`, code });
  let settlementRef;
  try {
    ({ settlementRef } = await payments().createSettlementAccount({
      businessName: `${p.name} common areas`, bankCode: pending.bankCode, accountNumber: pending.accountNumber,
    }));
  } catch (err) {
    throw upstream(`Could not register the account: ${err.message}`);
  }
  await db().run(
    `UPDATE properties SET payee_type = 'other', payee_fm_id = NULL, payee_bank_name = ?, payee_bank_code = ?,
       payee_account_number = ?, payee_account_name = ?, payee_settlement_ref = ? WHERE id = ?`,
    pending.bankName, pending.bankCode, pending.accountNumber, pending.accountName, settlementRef, p.id,
  );
  const fresh = await getProperty(p.id);
  const payee = await propertyPayee(fresh);
  await tellOwners(fresh, req.landlord, `Common-meter money at ${fresh.name}`, `${req.landlord.full_name} set it to go to ${payee.label}.`);
  res.json({ payee: await payeeDto(fresh) });
});
