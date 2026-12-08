import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSenderAddress, sendTransactionalEmail } from '../services/mailer.js';

describe('Transactional mailer sender validation', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('parses valid bare and display-name sender addresses and rejects malformed values', () => {
    expect(parseSenderAddress('no-reply@beeloftmetric.biz.id')).toEqual({
      formatted: 'BeeloftMetric <no-reply@beeloftmetric.biz.id>',
      email: 'no-reply@beeloftmetric.biz.id'
    });
    expect(parseSenderAddress('My Brand <ops@brand.id>')).toEqual({
      formatted: 'My Brand <ops@brand.id>',
      email: 'ops@brand.id'
    });
    expect(parseSenderAddress('0123456789abcdef0123456789abcdef0123456789abcdef')).toBeNull();
    expect(parseSenderAddress('bad\r\nheader@example.com')).toBeNull();
    expect(parseSenderAddress('')).toBeNull();
  });

  it('falls back to default sender without leaking a malformed EMAIL_FROM secret to Resend or logs', async () => {
    const fakeHexSecret = 'deadbeef0123456789abcdef0123456789abcdef01234567';
    let sentBody = '';
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sentBody = String(init?.body || '');
      return new Response(JSON.stringify({ id: 'email_123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as typeof fetch;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await sendTransactionalEmail(
      { RESEND_API_KEY: 're_test_key', EMAIL_FROM: fakeHexSecret },
      {
        to: 'user@example.com',
        subject: 'Reset password',
        text: 'Reset link',
        html: '<p>Reset link</p>'
      }
    );

    expect(res.delivered).toBe(true);
    expect(JSON.parse(sentBody).from).toBe('BeeloftMetric <no-reply@beeloftmetric.biz.id>');
    expect(sentBody).not.toContain(fakeHexSecret);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.[0] || '')).not.toContain(fakeHexSecret);
  });
});
