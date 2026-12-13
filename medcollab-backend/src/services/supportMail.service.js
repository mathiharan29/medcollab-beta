/**
 * Email the team when a doctor files a bug report, feature request or
 * feedback (beta 12-13, item 7). Tickets are always stored in MongoDB and
 * listed in the ops admin portal; this only adds an inbox alert.
 *
 * Off unless configured (Railway variables):
 *   RESEND_API_KEY       — https://resend.com API key
 *   SUPPORT_EMAIL_TO     — e.g. vocle.official@gmail.com
 *   SUPPORT_EMAIL_FROM   — a sender on a domain verified in Resend
 *                          (default "Vocle <onboarding@resend.dev>", which
 *                          Resend only delivers to the account owner)
 *
 * Never blocks or fails the request: runs after the ticket is saved and only
 * logs a warning if the provider is unreachable. The doctor's phone number is
 * not included.
 */
const logger = require('../utils/logger');

const LABEL = { bug: 'Bug report', feature: 'Feature request', feedback: 'Feedback' };

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const isConfigured = () => Boolean(process.env.RESEND_API_KEY && process.env.SUPPORT_EMAIL_TO);

const buildEmail = (ticket) => {
  const kind = LABEL[ticket.type] || 'Support ticket';
  const subject = `[Vocle ${kind}] ${String(ticket.title).slice(0, 120)}`;
  const rows = [
    ['From', ticket.userName || 'Doctor'],
    ['Ticket', String(ticket._id)],
    ['Filed', new Date(ticket.createdAt || Date.now()).toISOString()],
  ];
  const sections = [
    ['Description', ticket.description],
    ...(ticket.steps ? [['Steps to reproduce', ticket.steps]] : []),
    ...(ticket.context ? [['Context', ticket.context]] : []),
  ];
  const html = [
    `<h2 style="font-family:sans-serif">${escapeHtml(kind)}: ${escapeHtml(ticket.title)}</h2>`,
    '<table style="font-family:sans-serif;font-size:14px">',
    ...rows.map(([k, v]) => `<tr><td style="color:#666;padding-right:12px">${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`),
    '</table>',
    ...sections.map(([k, v]) => `<h3 style="font-family:sans-serif">${escapeHtml(k)}</h3><p style="font-family:sans-serif;white-space:pre-wrap">${escapeHtml(v)}</p>`),
    '<p style="font-family:sans-serif;color:#666">Open the Vocle ops admin portal → Support to triage.</p>',
  ].join('\n');
  const text = [
    `${kind}: ${ticket.title}`,
    ...rows.map(([k, v]) => `${k}: ${v}`),
    '',
    ...sections.flatMap(([k, v]) => [`${k}:`, v, '']),
  ].join('\n');
  return { subject, html, text };
};

/** Fire-and-forget; resolves to true when the provider accepted it. */
const notifySupportTicket = async (ticket) => {
  if (!isConfigured()) return false;
  const { subject, html, text } = buildEmail(ticket);
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: process.env.SUPPORT_EMAIL_FROM || 'Vocle <onboarding@resend.dev>',
        to: process.env.SUPPORT_EMAIL_TO.split(',').map((s) => s.trim()).filter(Boolean),
        subject,
        html,
        text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      logger.warn(`Support email not sent (${res.status})`);
      return false;
    }
    return true;
  } catch (err) {
    logger.warn(`Support email not sent: ${err?.message || err}`);
    return false;
  }
};

module.exports = { notifySupportTicket, buildEmail, isConfigured };
