import { BRAND_NAME, DEFAULT_FROM_EMAIL } from '../config/brand.js';
import { fetchWithTimeout, sanitizePublicHttpsUrl } from '../security/authGuard.js';
import type { EdgeEnv } from '../types.js';

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderBrandedEmailHtml(params: {
  origin: string;
  heading: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
  footerNote?: string;
}): string {
  const safeOrigin = sanitizePublicHttpsUrl(params.origin)?.replace(/\/+$/, '') || 'https://voution.com';
  const logoUrl = `${safeOrigin}/brand/voution-letter-wave-loop.gif`;
  const safeCtaUrl = escapeAttr(params.ctaUrl);
  const safeHeading = escapeAttr(params.heading);
  const safeCtaLabel = escapeAttr(params.ctaLabel);
  const footer = params.footerNote ? `<p style="margin:20px 0 0;font-size:12px;line-height:1.5;color:#64748b;">${escapeAttr(params.footerNote)}</p>` : '';

  return [
    '<!DOCTYPE html>',
    '<html lang="en"><body style="margin:0;padding:24px 16px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#0b0c10;">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">',
    '<tr><td style="padding:28px 32px 12px;text-align:center;background:#ffffff;border-bottom:1px solid #f1f5f9;">',
    `<img src="${escapeAttr(logoUrl)}" alt="${escapeAttr(BRAND_NAME)}" width="210" height="88" style="display:inline-block;border:0;outline:none;text-decoration:none;max-width:210px;height:auto;" />`,
    '</td></tr>',
    '<tr><td style="padding:28px 32px 32px;">',
    `<h1 style="margin:0 0 14px;font-size:20px;line-height:1.3;font-weight:700;color:#0b0c10;">${safeHeading}</h1>`,
    `<div style="font-size:15px;line-height:1.6;color:#334155;">${params.bodyHtml}</div>`,
    '<p style="margin:24px 0 18px;">',
    `<a href="${safeCtaUrl}" style="display:inline-block;padding:12px 24px;border-radius:9999px;background:#0b0c10;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;">${safeCtaLabel}</a>`,
    '</p>',
    `<p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;word-break:break-all;">Or open this link directly: <a href="${safeCtaUrl}" style="color:#059669;">${safeCtaUrl}</a></p>`,
    footer,
    '</td></tr></table></body></html>'
  ].join('');
}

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
  params: EmailSendParams,
  replyToEmail?: string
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
        ...(replyToEmail ? { replyTo: replyToEmail, reply_to: replyToEmail } : {}),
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
  const parsedTenantSender = parseSenderAddress(params.senderEmail);
  const parsedEnv = parseSenderAddress(env?.EMAIL_FROM);
  if (env?.EMAIL_FROM?.trim() && !parsedEnv) {
    // Never log the raw value in case a token or secret was mistakenly stored in EMAIL_FROM.
    console.warn('[mailer] Ignored malformed EMAIL_FROM value; falling back to default sender.');
  }
  const platformSender = parsedEnv ?? {
    formatted: `${BRAND_NAME} <${DEFAULT_FROM_EMAIL}>`,
    email: DEFAULT_FROM_EMAIL
  };

  // Prioritize tenant-configured HTTPS mail relay over global platform providers so org settings and tests actually hit the tenant relay
  const tenantRelay = params.customRelayUrl?.trim();
  if (tenantRelay) {
    const relayFromEmail = (parsedTenantSender ?? platformSender).email;
    return sendViaWebhookRelay(tenantRelay, relayFromEmail, params);
  }
  if (params.requireCustomRelay) {
    return {
      delivered: false,
      provider: 'webhook-relay',
      detail: 'No HTTPS mail relay URL is configured for this organization.'
    };
  }

  // SEC-15: Platform mail providers ALWAYS send from the fixed platform identity, never a
  // tenant-supplied From header. Put any valid tenant sender address in Reply-To instead.
  const resendFrom = platformSender.formatted;
  const fromEmail = platformSender.email;
  const replyToEmail =
    parsedTenantSender && parsedTenantSender.email.toLowerCase() !== fromEmail.toLowerCase()
      ? parsedTenantSender.email
      : undefined;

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
          ...(replyToEmail ? { reply_to: replyToEmail } : {}),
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
          ...(replyToEmail ? { reply_to: { email: replyToEmail } } : {}),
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
    return sendViaWebhookRelay(envRelay, fromEmail, params, replyToEmail);
  }

  return {
    delivered: false,
    provider: 'unconfigured',
    detail:
      'No transactional email provider configured yet. Set RESEND_API_KEY, MAILCHANNELS_API_KEY, or an HTTPS Mail Relay URL.'
  };
}
