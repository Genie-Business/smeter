// Tells a property owner, the moment a power payment for one of their meters is
// confirmed, how much of it will be paid out to them and where. Sent once per
// payment (in the app and by email); service-charge-only payments aren't the
// owner's money, so they're skipped.
import { db } from '../db.js';
import { ownerPaymentEmail, sendEmail } from '../providers/email.js';
import { koboToNaira } from '../util/http.js';
import { notify } from './notifications.js';
import { commonPayee } from './properties.js';

const naira = (kobo) => `₦${koboToNaira(Number(kobo) || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const SCHEDULES = { daily: 'daily', weekly: 'weekly', monthly: 'monthly' };

/** The owner's share of a payment, line by line (amounts in kobo). */
export function ownerShare(p, sourceLabel) {
  const lines = [{ label: sourceLabel ? `Power (${sourceLabel})` : 'Power', kobo: Number(p.energy_kobo) || 0 }];
  if (Number(p.debt_kobo) > 0) lines.push({ label: 'Old debt recovered', kobo: Number(p.debt_kobo) });
  // A levy the main owner sends to the property's common-meter account isn't the flat owner's.
  if (Number(p.common_levy_kobo) > 0 && !p.levy_settled_to) lines.push({ label: 'Common-area levy (for the common meter)', kobo: Number(p.common_levy_kobo) });
  if (Number(p.service_owner_kobo) > 0) lines.push({ label: 'Meter service charge (yours)', kobo: -Number(p.service_owner_kobo) });
  if (p.fee_bearer === 'landlord' && Number(p.fee_kobo) > 0) lines.push({ label: 'Payment fee (you cover it)', kobo: -Number(p.fee_kobo) });
  return { lines, netKobo: Number(p.landlord_net_kobo) || 0 };
}

export async function notifyOwnerOfPayment(p) {
  if (!p || p.kind === 'service' || p.kind === 'fm_charge') return;
  try {
    const [owner, meter] = await Promise.all([
      db().get('SELECT * FROM landlords WHERE id = ?', p.landlord_id),
      db().get('SELECT * FROM meters WHERE meter_id = ?', p.meter_id),
    ]);
    if (!owner) return;
    // A property's common meter: the money goes to the account its main owner chose.
    if (p.settled_to && meter) {
      const payee = await commonPayee(meter);
      if (payee && payee.type !== 'main_owner') {
        const net = naira(p.landlord_net_kobo);
        const body = `${naira(p.total_kobo)} was paid for the common meter ${p.meter_id}. ${net} will be paid to ${payee.label}.`;
        await notify({ recipientType: 'landlord', recipientId: owner.id, kind: 'payment', title: `Common meter payment`, body });
        if (payee.type === 'fm') {
          await notify({
            recipientType: 'fm', recipientId: payee.fmId, kind: 'payment', title: `${net} coming to you`,
            body: `${naira(p.total_kobo)} was paid for the common meter ${p.meter_id}. ${net} will be paid into your payout account.`,
          });
        }
        return;
      }
    }
    const sourceLabel = meter?.dual_source ? (p.source === 'b' ? meter.source_b_label || 'PO 2' : meter.source_a_label || 'PO 1') : null;
    const { lines, netKobo } = ownerShare(p, sourceLabel);
    const account = owner.account_number ? `${owner.bank_name} account ending ${String(owner.account_number).slice(-4)}` : 'your payout account';
    const schedule = SCHEDULES[owner.payout_schedule] ?? 'daily';
    const byOwner = p.initiated_by === 'landlord';
    const where = meter?.apartment ? `meter ${p.meter_id} (Apt ${meter.apartment})` : `meter ${p.meter_id}`;

    const title = netKobo > 0 ? `${naira(netKobo)} coming to you` : `Payment on ${where}`;
    const paid = byOwner ? `You paid ${naira(p.total_kobo)} for ${where}.` : `The tenant on ${where} paid ${naira(p.total_kobo)}.`;
    const levyNote = p.levy_settled_to ? ` The ${naira(p.common_levy_kobo)} common-areas levy goes to ${p.levy_settled_to}.` : '';
    const payout = netKobo > 0
      ? `${naira(netKobo)} will be paid into your ${account} with your ${schedule} payout.${levyNote}`
      : Number(p.service_owner_kobo) > 0
        ? `Nothing is paid out from this one: your share went to this month's meter service charge.`
        : `Nothing is paid out from this one.`;

    await notify({ recipientType: 'landlord', recipientId: owner.id, kind: 'payment', title, body: `${paid} ${payout}` });
    if (owner.email && !owner.deleted_at) {
      await sendEmail(ownerPaymentEmail({
        to: owner.email,
        ownerName: owner.full_name,
        title,
        paid,
        payout,
        reference: p.reference,
        lines: lines.map((l) => ({ label: l.label, amount: `${l.kobo < 0 ? '−' : ''}${naira(Math.abs(l.kobo))}` })),
        total: naira(netKobo),
      }));
    }
  } catch (err) {
    console.error('[owner-payments] notice failed', p.reference, err.message);
  }
}
