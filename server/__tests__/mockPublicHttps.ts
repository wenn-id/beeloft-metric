import { onTestFinished, vi } from 'vitest';
import * as transport from '../security/publicHttps.js';

// Use the test's provider fixture for external downloads and relay requests.
export function mockPublicHttps() {
  const spy = vi.spyOn(transport, 'requestPublicHttps').mockImplementation((url, { json, signal }) =>
    fetch(url, json === undefined
      ? { method: 'GET', redirect: 'manual', signal }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: json, redirect: 'error', signal })
  );
  const download = vi.spyOn(transport, 'downloadPublicMedia').mockImplementation(async (url, limit) => {
    const response = await fetch(url, { method: 'GET' });
    return { bytes: await transport.readBoundedBody(response, limit), contentType: response.headers.get('content-type') || '' };
  });
  onTestFinished(() => {
    spy.mockRestore();
    download.mockRestore();
  });
}
