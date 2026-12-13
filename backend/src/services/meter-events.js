// Meter-side events from the head-end, in plain words with next steps.
import { config } from '../config.js';

const labels = (meter) => ({ a: meter?.source_a_label || 'PO 1', b: meter?.source_b_label || 'PO 2' });

/** Which power option a meter event switched to ('a' | 'b'), or null for other events. */
export function sourceOfEvent(e) {
  const code = Number(e.code);
  if (code === config.geni.sourceBEventCode) return 'b';
  if (code === config.geni.sourceAEventCode) return 'a';
  return null;
}

/**
 * { title, body, steps, action } for a meter event, or null for ones not worth
 * showing (codes the head-end only lists as "Reserved").
 */
export function describeMeterEvent(e, meter) {
  const code = Number(e.code);
  const text = String(e.content ?? '').trim();
  const source = meter?.dual_source ? sourceOfEvent(e) : null;
  if (source) {
    const l = labels(meter);
    const to = l[source];
    const from = l[source === 'a' ? 'b' : 'a'];
    return {
      title: `Switched to ${to}`,
      body: `Your meter switched from ${from} to ${to} by itself.`,
      details: source === 'b'
        ? `${from} went off, so the meter moved you onto ${to} automatically.`
        : `${to} is back, so the meter moved you off ${from} automatically.`,
      steps: ['Nothing to do: the switch is automatic.', 'The live display shows which power option is in use.'],
      action: 'live',
    };
  }
  if (code === 1 || /power failure start/i.test(text)) {
    return {
      title: 'Grid power went off',
      body: 'Your meter lost supply from the grid.',
      details: 'This is an outage on the supply side. It isn’t caused by your meter or your credit.',
      steps: ['Wait for supply to return; the meter comes back on by itself.', 'If your neighbours have power and you don’t, contact your property owner.'],
      action: 'live',
    };
  }
  if (code === 2 || /power failure end/i.test(text)) {
    return {
      title: 'Grid power is back',
      body: 'Supply from the grid has returned to your meter.',
      details: null,
      steps: ['Nothing to do.'],
      action: 'live',
    };
  }
  if (/cover/i.test(text) || code === 40 || code === 41) {
    return {
      title: 'Meter cover opened',
      body: text || 'The meter reported that its cover was opened.',
      details: 'Opening the meter cover is recorded as possible tampering.',
      steps: ['If you didn’t expect work on the meter, tell your property owner.', 'Tampering can lead to the meter being disconnected.'],
      action: 'support',
    };
  }
  if (!text || /^reserved$/i.test(text)) return null;
  return { title: 'Meter alert', body: text, details: null, steps: [], action: null };
}

/** The power option a dual-source meter is on, from its last switch event (PO 1 until one is seen). */
export function activePower(meter) {
  if (!meter?.dual_source) return null;
  const source = meter.power_source === 'b' ? 'b' : 'a';
  return { source, label: labels(meter)[source], switchedAt: meter.power_source_at ?? null, demo: false };
}
