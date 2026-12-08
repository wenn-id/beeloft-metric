import { BRAND_NAME, DEFAULT_FROM_EMAIL } from '../config/brand.js';
import { fetchWithTimeout, sanitizePublicHttpsUrl } from '../security/authGuard.js';
import type { EdgeEnv } from '../types.js';

export interface EmailSendParams {
  to: string;
  subject: string;
  text: string;
  html: string;
  senderEmail?: string;
  customRelayUrl?: string;
  /** When true, only use the configured customRelayUrl and never silently fall back to global platform providers. */
  requireCustomRelay?: boolean;
}

export interface EmailSendResult {
  delivered: boolean;
  provider: 'resend' | 'mailchannels' | 'webhook-relay' | 'unconfigured';
  detail: string;
}

async function sendViaWebhookRelay(
  rawRelay: string,
  fromEmail: string,
  params: EmailSendParams
): Promise<EmailSendResult> {
  const safeRelay = sanitizePublicHttpsUrl(rawRelay);
  if (!safeRelay) {
    return {
      delivered: false,
      provider: 'webhook-relay',
      detail: 'Blocked mail relay URL: only public https:// hostnames are allowed.'
    };
  }
  try {
    const res = await fetchWithTimeout(safeRelay, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: fromEmail,
        to: params.to,
        subject: params.subject,
        text: params.text,
        html: params.html
      })
    });
    if (res.ok) {
      return {
        delivered: true,
        provider: 'webhook-relay',
        detail: `Delivered via HTTPS mail relay (${safeRelay})`
      };
    }
    return {
      delivered: false,
      provider: 'webhook-relay',
      detail: `HTTPS mail relay rejected request (HTTP ${res.status})`
    };
  } catch (err) {
    return {
      delivered: false,
      provider: 'webhook-relay',
      detail: err instanceof Error ? err.message : 'HTTPS mail relay network error'
    };
  }
}

const SIMPLE_EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/;

export function parseSenderAddress(raw: string | undefined): { formatted: string; email: string } | null {
  const trimmed = (raw || '').trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  const angleMatch = trimmed.match(/^([^<>]*?)<([^<>]+)>$/);
  if (angleMatch) {
    const email = angleMatch[2].trim();
    if (!SIMPLE_EMAIL_RE.test(email)) return null;
    const displayName = angleMatch[1].trim().replace(/^["']|["']$/g, '').trim();
    return {
      formatted: displayName ? `${displayName} <${email}>` : `${BRAND_NAME} <${email}>`,
      email
    };
  }
  if (!SIMPLE_EMAIL_RE.test(trimmed)) return null;
  return {
    formatted: `${BRAND_NAME} <${trimmed}>`,
    email: trimmed
  };
}

export async function sendTransactionalEmail(
  env: EdgeEnv | undefined,
  params: EmailSendParams
): Promise<EmailSendResult> {
  const parsedParam = parseSenderAddress(params.senderEmail);
  const parsedEnv = parsedParam ? null : parseSenderAddress(env?.EMAIL_FROM);
  if (!parsedParam && env?.EMAIL_FROM?.trim() && !parsedEnv) {
    // Never log the raw value in case a token or secret was mistakenly stored in EMAIL_FROM.
    console.warn('[mailer] Ignored malformed EMAIL_FROM value; falling back to default sender.');
  }
  const resolved = parsedParam ?? parsedEnv ?? {
    formatted: `${BRAND_NAME} <${DEFAULT_FROM_EMAIL}>`,
    email: DEFAULT_FROM_EMAIL
  };
  const resendFrom = resolved.formatted;
  const fromEmail = resolved.email;

  // Prioritize tenant-configured HTTPS mail relay over global platform providers so org settings and tests actually hit the tenant relay
  const tenantRelay = params.customRelayUrl?.trim();
  if (tenantRelay) {
    return sendViaWebhookRelay(tenantRelay, fromEmail, params);
  }
  if (params.requireCustomRelay) {
    return {
      delivered: false,
      provider: 'webhook-relay',
      detail: 'No HTTPS mail relay URL is configured for this organization.'
    };
  }

  if (env?.RESEND_API_KEY) {
    try {
      const res = await fetchWithTimeout('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: resendFrom,
          to: [params.to],
          subject: params.subject,
          text: params.text,
          html: params.html
        })
      });
      if (res.ok) {
        const body = (await res.json()) as { id?: string };
        return {
          delivered: true,
          provider: 'resend',
          detail: `Delivered via Resend (id: ${body.id || 'ok'})`
        };
      }
      const errTxt = await res.text();
      const detail = `Resend rejected message (${res.status}): ${errTxt.slice(0, 140)}`;
      console.error(`[mailer] ${detail}`);
      return {
        delivered: false,
        provider: 'resend',
        detail
      };
    } catch (err) {
      return {
        delivered: false,
        provider: 'resend',
        detail: err instanceof Error ? err.message : 'Resend network error'
      };
    }
  }

  if (env?.MAILCHANNELS_API_KEY) {
    try {
      const res = await fetchWithTimeout('https://api.mailchannels.net/tx/v1/send', {
        method: 'POST',
        headers: {
          'X-Api-Key': env.MAILCHANNELS_API_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: params.to }] }],
          from: { email: fromEmail, name: BRAND_NAME },
          subject: params.subject,
          content: [
            { type: 'text/plain', value: params.text },
            { type: 'text/html', value: params.html }
          ]
        })
      });
      if (res.ok || res.status === 202) {
        return {
          delivered: true,
          provider: 'mailchannels',
          detail: `Accepted by MailChannels for ${params.to}`
        };
      }
      const errTxt = await res.text();
      const detail = `MailChannels error (${res.status}): ${errTxt.slice(0, 140)}`;
      console.error(`[mailer] ${detail}`);
      return {
        delivered: false,
        provider: 'mailchannels',
        detail
      };
    } catch (err) {
      return {
        delivered: false,
        provider: 'mailchannels',
        detail: err instanceof Error ? err.message : 'MailChannels network error'
      };
    }
  }

  const envRelay = env?.SMTP_RELAY_URL?.trim();
  if (envRelay) {
    return sendViaWebhookRelay(envRelay, fromEmail, params);
  }

  return {
    delivered: false,
    provider: 'unconfigured',
    detail:
      'No transactional email provider configured yet. Set RESEND_API_KEY, MAILCHANNELS_API_KEY, or an HTTPS Mail Relay URL.'
  };
}
