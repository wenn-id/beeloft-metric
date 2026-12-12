import dns from 'node:dns/promises';
import https from 'node:https';
import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { downloadPublicMedia, readBoundedBody } from '../security/publicHttps.js';
import { sendTransactionalEmail } from '../services/mailer.js';
import { extractReadablePdfText } from '../services/knowledgeReplyAgent.js';
import { buildConnectionMap, isNetworkKey } from '../workspaceTemplate.js';

afterEach(() => vi.restoreAllMocks());

function mockHttps(status: number, location?: string) {
  return vi.spyOn(https, 'request').mockImplementation((options, callback) => {
    const response = Object.assign(Readable.from([Buffer.from('image')], { objectMode: false }), {
      statusCode: status, headers: { location, 'content-type': 'image/jpeg' }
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

it('extracts escaped and nested PDF text and handles unfinished literals within the scan limit', () => {
  const parse = (value: string) => extractReadablePdfText(new TextEncoder().encode('%PDF-1.4\n' + value));
  expect(parse('(one \\(two\\)) Tj (three (four)) \'').text).toBe('one (two) three (four)');
  expect(parse('(' + '\\('.repeat(260000)).text).toBe('');
});

it('uses catalogue keys and prototype-free connection maps', () => {
  expect(Object.getPrototypeOf(buildConnectionMap({}))).toBeNull();
  expect(isNetworkKey('__proto__')).toBe(false);
  expect(isNetworkKey('instagram')).toBe(true);
});
