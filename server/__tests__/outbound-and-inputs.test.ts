import dns from 'node:dns/promises';
import https from 'node:https';
import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { downloadPublicMedia, readBoundedBody, requestPublicHttps } from '../security/publicHttps.js';
import { sendTransactionalEmail } from '../services/mailer.js';
import { extractReadablePdfText } from '../services/knowledgeReplyAgent.js';
import { buildConnectionMap, isNetworkKey } from '../workspaceTemplate.js';

afterEach(() => vi.restoreAllMocks());

function mockHttps(status: number, location?: string, extraHeaders?: Record<string, string>) {
  return vi.spyOn(https, 'request').mockImplementation((options, callback) => {
    const response = Object.assign(Readable.from([Buffer.from('image')], { objectMode: false }), {
      statusCode: status,
      headers: { location, 'content-type': 'image/jpeg', ...extraHeaders }
    });
    return { on: vi.fn(), end: () => callback(response) };
  });
}

it('pins the checked public address while retaining the original TLS and HTTP hostname', async () => {
  const lookup = vi.spyOn(dns, 'lookup').mockResolvedValue([{ family: 4, address: '93.184.216.34' }]);
  const request = mockHttps(200);
  const result = await downloadPublicMedia('https://cdn.example.org/image.jpg', 5);
  expect(result).toMatchObject({ contentType: 'image/jpeg', bytes: new TextEncoder().encode('image') });
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toMatchObject({
    hostname: '93.184.216.34', servername: 'cdn.example.org', headers: { Host: 'cdn.example.org' }, agent: false
  });
});

it('checks every redirect and rejects a mixed DNS answer before the second connection', async () => {
  vi.spyOn(dns, 'lookup')
    .mockResolvedValueOnce([{ family: 4, address: '93.184.216.34' }])
    .mockResolvedValueOnce([{ family: 4, address: '93.184.216.34' }, { family: 6, address: 'fd00::1' }]);
  const request = mockHttps(302, 'https://other.example.org/image');
  expect(await downloadPublicMedia('https://cdn.example.org/image', 10)).toHaveProperty('error');
  expect(request).toHaveBeenCalledTimes(1);
});

it('stops reading oversized bodies even without a content length', async () => {
  const cancel = vi.fn();
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(8)); },
    cancel
  });
  await expect(readBoundedBody(new Response(body), 10)).rejects.toThrow('size limit');
  expect(cancel).toHaveBeenCalled();
});

it('blocks private mail destinations, refuses redirects and hides failure details', async () => {
  vi.spyOn(dns, 'lookup')
    .mockResolvedValueOnce([{ family: 4, address: '10.1.2.3' }])
    .mockResolvedValue([{ family: 4, address: '93.184.216.34' }]);
  const request = mockHttps(307, 'https://other.example.org/');
  const send = () => sendTransactionalEmail(undefined, {
    customRelayUrl: 'https://relay.example.org/send', to: 'test@example.org', subject: 'Test', text: 'Test', html: 'Test'
  });
  const blocked = await send();
  expect(request).not.toHaveBeenCalled();
  expect(blocked.delivered).toBe(false);
  expect(await send()).toEqual(blocked);
  expect(request).toHaveBeenCalledTimes(1);
});

it('rejects non-identity Content-Encoding on Node media downloads while accepting identity', async () => {
  vi.spyOn(dns, 'lookup').mockResolvedValue([{ family: 4, address: '93.184.216.34' }]);
  const reqGzip = mockHttps(200, undefined, { 'content-encoding': 'gzip' });
  const gzipRes = await downloadPublicMedia('https://cdn.example.org/image.jpg', 1024);
  expect(gzipRes).toHaveProperty('error');
  expect(reqGzip.mock.calls[0][0]).toMatchObject({ headers: { 'Accept-Encoding': 'identity' } });
  reqGzip.mockRestore();

  mockHttps(200, undefined, { 'content-encoding': 'identity' });
  const idRes = await downloadPublicMedia('https://cdn.example.org/image.jpg', 1024);
  expect(idRes).toMatchObject({ contentType: 'image/jpeg', bytes: new TextEncoder().encode('image') });
});

it('uses manual redirect mode on Worker fetch and explicitly rejects redirect responses for JSON relays', async () => {
  const cancel = vi.fn().mockResolvedValue(undefined);
  const redirectBody = new ReadableStream({ cancel });
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    .mockResolvedValueOnce(
      new Response(redirectBody, { status: 307, headers: { location: 'https://other.example.org/' } })
    );
  vi.stubGlobal('process', undefined);
  try {
    const okRes = await requestPublicHttps('https://relay.example.org/send', {
      signal: AbortSignal.timeout(5_000),
      json: '{"ok":true}'
    });
    expect(okRes.status).toBe(200);
    expect(fetchSpy.mock.calls[0][1]).toMatchObject({ redirect: 'manual', method: 'POST' });

    await expect(
      requestPublicHttps('https://relay.example.org/send', {
        signal: AbortSignal.timeout(5_000),
        json: '{"ok":true}'
      })
    ).rejects.toThrow('Redirects are not allowed.');
    expect(fetchSpy.mock.calls[1][1]).toMatchObject({ redirect: 'manual', method: 'POST' });
    expect(cancel).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('extracts escaped and nested PDF text, skips PDF comments before literals, and handles unfinished literals within the scan limit', () => {
  const parse = (value: string) => extractReadablePdfText(new TextEncoder().encode('%PDF-1.4\n' + value));
  expect(parse('(one \\(two\\)) Tj (three (four)) \'').text).toBe('one (two) three (four)');
  expect(parse('% (\nBT (Shipping takes two days) Tj ET').text).toBe('Shipping takes two days');
  expect(parse('% (\r\nBT (50% off (today)) Tj ET').text).toBe('50% off (today)');
  expect(parse('(' + '\\('.repeat(260000)).text).toBe('');
});

it('uses catalogue keys and prototype-free connection maps', () => {
  expect(Object.getPrototypeOf(buildConnectionMap({}))).toBeNull();
  expect(isNetworkKey('__proto__')).toBe(false);
  expect(isNetworkKey('instagram')).toBe(true);
});
