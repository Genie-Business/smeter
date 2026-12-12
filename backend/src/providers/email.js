// Email delivery for login codes, password resets, payout-change codes and
// tenant invites. 'resend' sends through Resend (https://resend.com); 'log'
// prints instead of sending (default until RESEND_API_KEY is set).
import { config } from '../config.js';

export const sentEmails = []; // inspected by tests; capped

class LogEmail {
  async send({ to, subject, text }) {
    sentEmails.push({ to, subject, text, at: new Date().toISOString() });
    if (sentEmails.length > 200) sentEmails.shift();
    if (!config.isTest) console.log(`[email:log] to=${to} subject="${subject}" :: ${text}`);
  }
}

class ResendEmail {
  async send({ to, subject, text, html }) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.email.resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: config.email.from,
        to: [to],
        subject,
        text,
        html,
        ...(config.email.replyTo ? { reply_to: config.email.replyTo } : {}),
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Email send failed (${res.status}): ${await res.text()}`);
  }
}

let provider;
export function email() {
  provider ??= config.email.provider === 'resend' ? new ResendEmail() : new LogEmail();
  return provider;
}

/** Best-effort send: failures are logged, never thrown into the request. */
export async function sendEmail(message) {
  try {
    await email().send(message);
    return true;
  } catch (err) {
    console.error('[email] send failed', err.message);
    return false;
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function layout(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;background:#f5f4ef;font-family:Arial,Helvetica,sans-serif;color:#0f0f0e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px">
<tr><td style="padding:28px 28px 8px;font-size:22px;font-weight:800;letter-spacing:-0.5px">SMETER<span style="color:#9d10a9">.</span></td></tr>
<tr><td style="padding:8px 28px 28px;font-size:15px;line-height:1.55">
<h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>${bodyHtml}</td></tr></table>
<p style="font-size:12px;color:#62615d;margin:16px 0 0">smeter, operated by Genie Business Ltd. Smart prepaid metering for African homes.<br>How we use your data: <a href="https://smeter.app/privacy" style="color:#62615d">smeter.app/privacy</a></p>
</td></tr></table></body></html>`;
}

const codeBlock = (code) =>
  `<p style="font-size:32px;font-weight:800;letter-spacing:8px;margin:18px 0;color:#9d10a9">${esc(code)}</p>`;

/** A one-time code email. `purpose` is shown in the subject and heading. */
export function codeEmail({ to, purpose, code, detail }) {
  const minutes = config.otp.ttlMinutes;
  const subject = `${code} is your smeter ${purpose} code`;
  const text = `Your smeter ${purpose} code is ${code}. ${detail ? `${detail} ` : ''}It expires in ${minutes} minutes. If you didn't ask for it, you can ignore this email.`;
  const html = layout(`Your ${purpose} code`, `${detail ? `<p style="margin:0">${esc(detail)}</p>` : ''}${codeBlock(code)}
<p style="margin:0;color:#62615d">It expires in ${minutes} minutes. Don't share it with anyone. If you didn't ask for it, you can ignore this email.</p>`);
  return { to, subject, text, html };
}

export function inviteEmail({ to, ownerName, meterId }) {
  const subject = `${ownerName} added your meter to smeter`;
  const text = `${ownerName} added your meter ${meterId} to smeter. Get the smeter app and sign in with your meter number to buy power and track your usage. Your login codes will come to this email. How we use your data: https://smeter.app/privacy`;
  const html = layout('Your meter is on smeter', `<p style="margin:0 0 12px">${esc(ownerName)} added your meter <b>${esc(meterId)}</b> to smeter.</p>
<p style="margin:0 0 12px">Get the smeter app and sign in with your meter number to buy power and track your usage. Your login codes will come to this email.</p>`);
  return { to, subject, text, html };
}

/** A property owner invited someone to be their facility manager. */
export function fmInviteEmail({ to, ownerName, fmName, code, days }) {
  const subject = `${ownerName} added you as facility manager on smeter`;
  const text = `Hi ${fmName}, ${ownerName} added you as their facility manager on smeter. Get the smeter app, choose "Facility manager", then "Set up account", and enter this email with the code ${code} to choose your password. The code is valid for ${days} days. How we use your data: https://smeter.app/privacy`;
  const html = layout('You’re a facility manager on smeter', `<p style="margin:0 0 12px">Hi ${esc(fmName)}, ${esc(ownerName)} added you as their facility manager on smeter. You’ll look after their meters’ tamper codes and the common meters (pool, security lights, lifts).</p>
<p style="margin:0 0 6px">Get the smeter app, choose <b>Facility manager</b>, then <b>Set up account</b>, and enter this email with the code:</p>${codeBlock(code)}
<p style="margin:0;color:#62615d">The code is valid for ${days} days. If you weren’t expecting this, you can ignore this email.</p>`);
  return { to, subject, text, html };
}

/** A property manager invites another flat owner into their property. */
export function propertyInviteEmail({ to, managerName, propertyName, address }) {
  const subject = `${managerName} invited you to ${propertyName} on smeter`;
  const text = `${managerName} invited you to join ${propertyName} (${address}) on smeter as a flat owner. Owners in a property share its common meters (pool, security lights, lifts) and approve changes to them together. Your flats, prices, tenants and payouts stay yours. Open the smeter app, sign in or register as a property owner with this email address, then accept the invite under Profile > Properties.`;
  const html = layout(`Join ${esc(propertyName)} on smeter`, `<p style="margin:0 0 12px">${esc(managerName)} invited you to join <b>${esc(propertyName)}</b> (${esc(address)}) on smeter as a flat owner.</p>
<p style="margin:0 0 12px">Owners in a property share its common meters (pool, security lights, lifts) and approve changes to them together. Your flats, prices, tenants and payouts stay yours.</p>
<p style="margin:0;color:#62615d">Open the smeter app, sign in or register as a property owner with <b>${esc(to)}</b>, then accept the invite under <b>Profile › Properties</b>.</p>`);
  return { to, subject, text, html };
}

/** Owner's notice of a confirmed payment and their share of it. */
export function ownerPaymentEmail({ to, ownerName, title, paid, payout, reference, lines, total }) {
  const subject = title;
  const text = [`${paid} ${payout}`, '', ...lines.map((l) => `${l.label}: ${l.amount}`), `To you: ${total}`, '', `Reference ${reference}`].join('\n');
  const rows = lines.map((l) => `<tr><td style="padding:6px 0;color:#62615d">${esc(l.label)}</td><td align="right" style="padding:6px 0">${esc(l.amount)}</td></tr>`).join('');
  const html = layout(title, `<p style="margin:0 0 6px">Hi ${esc(String(ownerName ?? '').split(/\s+/)[0] || 'there')},</p>
<p style="margin:0 0 12px">${esc(paid)} ${esc(payout)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e7e4ec;margin:8px 0">${rows}
<tr><td style="padding:10px 0;border-top:1px solid #e7e4ec;font-weight:700">To you</td><td align="right" style="padding:10px 0;border-top:1px solid #e7e4ec;font-weight:700;color:#9d10a9">${esc(total)}</td></tr></table>
<p style="margin:8px 0 0;font-size:13px;color:#62615d">Reference ${esc(reference)}. Payouts are made by Paystack on the schedule you chose in the smeter app.</p>`);
  return { to, subject, text, html };
}

/** j***@example.com */
export function maskEmail(address) {
  const [user, domain] = String(address ?? '').split('@');
  if (!domain) return '';
  return `${user.slice(0, 1)}${'*'.repeat(Math.max(2, Math.min(6, user.length - 1)))}@${domain}`;
}
