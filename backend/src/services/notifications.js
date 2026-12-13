import { db, now } from '../db.js';

/**
 * Next steps and an in-app action for notifications stored without their own,
 * by kind. Actions are screen names the apps map to a route.
 */
const GUIDE = {
  vended: { steps: ['Nothing to do: units load onto your meter by themselves.', 'If they haven’t arrived within 15 minutes, open My tokens and key the token in.'], action: 'tokens' },
  relay: { steps: ['If you didn’t expect this, contact your property owner.', 'The home screen shows whether supply is on or off.'], action: 'home' },
  power: { steps: ['Nothing to do: the meter switched supply by itself.', 'The live display shows which power option is in use.'], action: 'live' },
  tariff: { steps: ['Your next purchase uses the new price.', 'Units you already bought are not affected.'], action: 'buy' },
  service: { steps: ['Any amount due is added to your next purchase.'], action: 'home' },
  mode: { steps: ['Open the app home screen to see how tokens reach your meter now.'], action: 'home' },
  security: { steps: ['If this wasn’t you, change your sign-in details and contact support.'], action: 'support' },
  payment: { steps: ['Open the payments list for the details.'], action: 'home' },
};

/** Store an in-app notification. Never throws into the caller. */
export async function notify({ recipientType, recipientId, kind, title, body, details = null, steps = null, action = null }) {
  try {
    await db().run(
      `INSERT INTO notifications (recipient_type, recipient_id, kind, title, body, details, steps, action) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      recipientType, String(recipientId), kind, title, body, details, steps ? JSON.stringify(steps) : null, action,
    );
  } catch (err) {
    console.error('[notify] failed', err.message);
  }
}

function parseSteps(raw) {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/** API shape of a notification, with guidance filled in by kind when it has none. */
export function notificationDto(n) {
  const guide = GUIDE[n.kind] ?? {};
  return {
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body,
    details: n.details ?? null,
    steps: n.steps ? parseSteps(n.steps) : guide.steps ?? [],
    action: n.action ?? guide.action ?? null,
    read: Boolean(n.read_at),
    createdAt: n.created_at,
  };
}

export async function listNotifications(recipientType, recipientId, limit = 50) {
  const rows = await db().all(
    `SELECT id, kind, title, body, details, steps, action, read_at, created_at FROM notifications
     WHERE recipient_type = ? AND recipient_id = ? ORDER BY id DESC LIMIT ?`,
    recipientType, String(recipientId), limit,
  );
  return rows.map(notificationDto);
}

export async function markAllRead(recipientType, recipientId) {
  await db().run(
    `UPDATE notifications SET read_at = ? WHERE recipient_type = ? AND recipient_id = ? AND read_at IS NULL`,
    now(), recipientType, String(recipientId),
  );
}

export async function unreadCount(recipientType, recipientId) {
  const row = await db().get(
    `SELECT COUNT(*) AS n FROM notifications WHERE recipient_type = ? AND recipient_id = ? AND read_at IS NULL`,
    recipientType, String(recipientId),
  );
  return row.n;
}
