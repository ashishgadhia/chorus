// Email to people: invites, "now" messages, the daily digest, escalations. Provider `log` writes to the log (local,
// test); `sendgrid` posts to the SendGrid API with the key from Secret Manager. No other provider in v1.
import type { Logger } from "pino";

export interface Mail { to: string; subject: string; text: string; html?: string }
export interface Mailer {
  send(mail: Mail): Promise<void>;
  /** For tests and the log provider: everything sent so far. */
  sent: Mail[];
}

export function logMailer(log: Logger): Mailer {
  const sent: Mail[] = [];
  return {
    sent,
    async send(mail) {
      sent.push(mail);
      if (sent.length > 500) sent.shift();
      log.info({ to: mail.to, subject: mail.subject }, "mail (log provider)");
    },
  };
}

export function sendgridMailer(log: Logger, apiKey: string, from: string): Mailer {
  const sent: Mail[] = [];
  const m = from.match(/^(.*?)<([^>]+)>$/);
  const fromObj = m ? { name: m[1].trim().replace(/^"|"$/g, ""), email: m[2].trim() } : { email: from.trim() };
  return {
    sent,
    async send(mail) {
      const r = await fetch("https://api.sendgrid.com/v3/mail/send", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ personalizations: [{ to: [{ email: mail.to }] }], from: fromObj, subject: mail.subject, content: [{ type: "text/plain", value: mail.text }, ...(mail.html ? [{ type: "text/html", value: mail.html }] : [])] }),
      });
      if (!r.ok) {
        log.error({ status: r.status, to: mail.to, subject: mail.subject }, "sendgrid refused the mail");
        throw new Error(`sendgrid: ${r.status}`);
      }
      sent.push({ to: mail.to, subject: mail.subject, text: "" });
      if (sent.length > 100) sent.shift();
      log.info({ to: mail.to, subject: mail.subject }, "mail sent");
    },
  };
}
