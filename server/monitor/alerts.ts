/**
 * Alerts go to ADMIN_EMAIL and, when NTFY_URL is set, to the ntfy app as a
 * phone push notification. Either failing doesn't stop the other.
 */
import { rateLimiter } from '../auth.ts';
import { sendMonitorAlertEmail } from '../email.ts';
import { config, errorText, get, has } from './config.ts';

export interface Alert {
  title: string;
  message: string;
  /** urgent: something is down or critical. Sent at max priority, so it can break through Do Not Disturb if allowed. */
  level: 'urgent' | 'warning' | 'info';
  /** ntfy emoji tags, e.g. `rotating_light`. */
  tags?: string[];
}

// A safety valve: a flapping site or a misconfiguration can't send hundreds of alerts.
const alertLimit = rateLimiter(30, 60 * 60 * 1000);

const PRIORITY = { urgent: 5, warning: 4, info: 3 } as const;

export async function sendAlert(alert: Alert): Promise<{ email: string | null; push: string | null }> {
  if (!alertLimit('all')) {
    console.warn(`Alert dropped (over 30 an hour): ${alert.title}`);
    return { email: 'Too many alerts this hour', push: 'Too many alerts this hour' };
  }
  const link = `${config.siteUrl}/admin/monitor`;
  const [email, push] = await Promise.all([
    sendMonitorAlertEmail(alert.title, alert.message, link).then(
      () => null,
      (err) => {
        console.error('Monitor alert email failed:', err);
        return errorText(err);
      }
    ),
    has.ntfy()
      ? sendPush(alert, link).then(
          () => null,
          (err) => {
            console.error('Monitor push failed:', err);
            return errorText(err);
          }
        )
      : Promise.resolve('NTFY_URL is not set')
  ]);
  return { email, push };
}

/** Publishes as JSON, so titles and messages can use any characters. */
async function sendPush(alert: Alert, link: string): Promise<void> {
  const topicUrl = new URL(config.ntfy.url!);
  const parts = topicUrl.pathname.split('/').filter(Boolean);
  const topic = parts.pop();
  if (!topic) throw new Error('NTFY_URL needs a topic, e.g. https://ntfy.sh/my-topic');
  const base = `${topicUrl.origin}/${parts.join('/')}`.replace(/\/$/, '');

  const res = await get(base, {
    method: 'POST',
    timeoutMs: 10_000,
    headers: {
      'content-type': 'application/json',
      ...(config.ntfy.token ? { authorization: `Bearer ${config.ntfy.token}` } : {})
    },
    body: JSON.stringify({
      topic,
      title: alert.title,
      message: alert.message,
      priority: PRIORITY[alert.level],
      tags: alert.tags ?? [],
      click: link
    })
  });
  if (!res.ok) throw new Error(`ntfy answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
}
