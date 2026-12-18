/**
 * Email delivery. Chosen at runtime, in order:
 *   1. Resend API  when RESEND_API_KEY is set (production).
 *   2. SMTP        when SMTP_HOST is set (dev uses Mailpit on :1029).
 *   3. Console     fallback so the flows still work unconfigured.
 */

export const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'joe@devotion.software';

interface Message {
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
}

export async function sendSubmissionEmail(s: { name: string; email: string; message: string }): Promise<void> {
  const subject = `New message from ${s.name}`;
  const text = `${s.message}\n\n${s.name}\n${s.email}\n\nReply to this email to answer them, or see every message at /admin.`;
  const html = layout(`
    <p style="margin:0 0 4px;font-size:13px;color:#6b6766;text-transform:uppercase;letter-spacing:0.06em;">New message</p>
    <p style="margin:0 0 20px;font-size:20px;font-weight:700;">${esc(s.name)}
      <a href="mailto:${esc(s.email)}" style="display:block;font-size:15px;font-weight:400;color:#ec3013;">${esc(s.email)}</a></p>
    <div style="white-space:pre-wrap;font-size:15px;line-height:1.6;border-left:3px solid #ec3013;padding-left:14px;">${esc(s.message)}</div>
    <p style="margin:24px 0 0;font-size:13px;color:#8a8685;">Reply to this email to answer ${esc(s.name.split(' ')[0] || s.name)}.</p>`);
  await deliver({ to: ADMIN_EMAIL, replyTo: s.email, subject, html, text }, `message from ${s.name} <${s.email}>`);
}

export async function sendAdminCodeEmail(code: string): Promise<void> {
  const subject = `Your Devotion Software admin code: ${code}`;
  const text = `Your admin sign-in code is ${code}\nIt expires in 10 minutes.\n\nIf you didn't request this, you can ignore it.`;
  const html = layout(`
    <p style="margin:0 0 16px;font-size:15px;color:#5b5756;">Use this code to sign in to the Devotion Software admin.</p>
    <div style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:32px;font-weight:700;letter-spacing:0.22em;text-align:center;background:#f3f2f2;border-radius:12px;padding:20px 12px;">${code}</div>
    <p style="margin:16px 0 0;font-size:13px;color:#8a8685;">It expires in 10 minutes. If you didn't request it, you can ignore this email.</p>`);
  await deliver({ to: ADMIN_EMAIL, subject, html, text }, `code: ${code}  (valid 10 min)`);
}

export async function sendMonitorAlertEmail(title: string, message: string, link: string): Promise<void> {
  const text = `${message}\n\nSee the monitor: ${link}`;
  const html = layout(`
    <p style="margin:0 0 4px;font-size:13px;color:#6b6766;text-transform:uppercase;letter-spacing:0.06em;">Monitor</p>
    <p style="margin:0 0 16px;font-size:20px;font-weight:700;">${esc(title)}</p>
    <div style="white-space:pre-wrap;font-size:15px;line-height:1.6;">${esc(message)}</div>
    <p style="margin:24px 0 0;"><a href="${esc(link)}" style="color:#ec3013;font-weight:600;">Open the monitor</a></p>`);
  await deliver({ to: ADMIN_EMAIL, subject: title, html, text }, `${title}\n    ${message.replace(/\n/g, '\n    ')}`);
}

async function deliver(msg: Omit<Message, 'from'>, consoleBody: string): Promise<void> {
  const full: Message = { from: process.env.EMAIL_FROM || 'Devotion Software <no-reply@devotion.local>', ...msg };
  if (process.env.RESEND_API_KEY) await sendViaResend(full);
  else if (process.env.SMTP_HOST) await sendViaSmtp(full);
  else console.log(`\n📨  ${full.subject}\n    to: ${full.to}\n    ${consoleBody}\n`);
}

async function sendViaResend(msg: Message): Promise<void> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: msg.from,
      to: [msg.to],
      reply_to: msg.replyTo,
      subject: msg.subject,
      html: msg.html,
      text: msg.text
    })
  });
  if (!res.ok) throw new Error(`Resend failed (${res.status}): ${await res.text().catch(() => '')}`);
}

let transport: Promise<import('nodemailer').Transporter> | null = null;

async function sendViaSmtp(msg: Message): Promise<void> {
  transport ??= import('nodemailer').then((nodemailer) => {
    const user = process.env.SMTP_USER;
    return nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: user ? { user, pass: process.env.SMTP_PASSWORD } : undefined
    });
  });
  await (await transport).sendMail(msg);
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function layout(body: string): string {
  return `<!doctype html>
<html><body style="margin:0;background:#f3f2f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#201e1d;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;"><tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border-radius:20px;">
      <tr><td style="padding:28px 32px 0;">
        <span style="display:inline-block;width:14px;height:14px;border-radius:50%;background:#ec3013;vertical-align:middle;"></span>
        <span style="font-weight:800;font-size:16px;vertical-align:middle;margin-left:8px;"><span style="color:#ec3013;">Dev</span>otion Software</span>
      </td></tr>
      <tr><td style="padding:24px 32px 32px;">${body}</td></tr>
    </table>
  </td></tr></table>
</body></html>`;
}
