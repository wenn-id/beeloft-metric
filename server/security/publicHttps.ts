import { isPrivateOrReservedIp, sanitizePublicHttpsUrl } from './authGuard.js';

type Options = { signal: AbortSignal; json?: string };

// Node's HTTPS client connects directly to a checked address. Keep the original
// hostname for certificate verification, SNI and the HTTP Host header.
async function requestNode(url: URL, options: Options): Promise<Response> {
  const dnsModule = 'node:dns/promises';
  const httpsModule = 'node:https';
  const streamModule = 'node:stream';
  const dns: typeof import('node:dns/promises') = (await import(/* @vite-ignore */ dnsModule)).default;
  const https: typeof import('node:https') = (await import(/* @vite-ignore */ httpsModule)).default;
  const { Readable }: typeof import('node:stream') = await import(/* @vite-ignore */ streamModule);
  const addresses = await new Promise<import('node:dns').LookupAddress[]>((resolve, reject) => {
    const abort = () => reject(options.signal.reason);
    options.signal.throwIfAborted();
    options.signal.addEventListener('abort', abort, { once: true });
    dns.lookup(url.hostname, { all: true }).then(resolve, reject)
      .finally(() => options.signal.removeEventListener('abort', abort));
  });
  if (!addresses.length || addresses.some(({ address }) => isPrivateOrReservedIp(address))) {
    throw new Error('Destination is not public.');
  }
  options.signal.throwIfAborted();
  const address = addresses.find((item) => item.family === 4) ?? addresses[0];
  return new Promise((resolve, reject) => {
    const request = https.request({
      hostname: address.address,
      family: address.family,
      port: Number(url.port || 443),
      servername: url.hostname,
      agent: false,
      path: url.pathname + url.search,
      method: options.json === undefined ? 'GET' : 'POST',
      headers: {
        Host: url.host,
        ...(options.json === undefined
          ? { 'Accept-Encoding': 'identity' }
          : { 'Content-Type': 'application/json' })
      },
      signal: options.signal
    }, (incoming) => {
      const status = incoming.statusCode ?? 502;
      if (status < 200 || status > 599) {
        incoming.destroy();
        reject(new Error('Invalid HTTPS response.'));
        return;
      }
      const headers = new Headers();
      for (const name of ['content-length', 'content-type', 'location']) {
        const value = incoming.headers[name];
        if (typeof value === 'string') headers.set(name, value);
      }
      if (options.json !== undefined || status !== 200) {
        incoming.destroy();
        resolve(new Response(null, { status, headers }));
        return;
      }
      const rawEncoding = incoming.headers['content-encoding'];
      const encodingHeader = Array.isArray(rawEncoding) ? rawEncoding.join(',') : (rawEncoding ?? '');
      const codings = encodingHeader
        .split(',')
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean);
      if (codings.some((coding) => coding !== 'identity')) {
        incoming.destroy();
        reject(new Error('Unsupported Content-Encoding on media response.'));
        return;
      }
      resolve(new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, { status, headers }));
    });
    request.on('upgrade', (_response, socket) => {
      socket.destroy();
      reject(new Error('Unexpected protocol upgrade.'));
    });
    request.on('error', reject);
    request.end(options.json);
  });
}

export async function requestPublicHttps(raw: string, options: Options): Promise<Response> {
  const url = sanitizePublicHttpsUrl(raw);
  if (!url) throw new Error('Invalid public HTTPS destination.');
  if (typeof process !== 'undefined' && process.versions?.node) {
    return requestNode(new URL(url), options);
  }
  // The Worker uses platform fetch with manual redirects (compatible without fetch_redirect_error).
  // JSON relay calls reject redirect responses explicitly; media downloads revalidate redirect targets.
  const response = await fetch(url, {
    signal: options.signal,
    redirect: 'manual',
    ...(options.json === undefined ? {} : {
      method: 'POST', body: options.json, headers: { 'Content-Type': 'application/json' }
    })
  });
  if (
    options.json !== undefined &&
    (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400))
  ) {
    await response.body?.cancel();
    throw new Error('Redirects are not allowed.');
  }
  return response;
}

export async function readBoundedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) throw new Error('Empty media response.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('Media exceeds size limit.');
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('Media exceeds size limit.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (!size) throw new Error('Empty media response.');
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

// Ten seconds of setup plus four seconds per MiB, bounded even for oversized inputs.
export function mediaTransferTimeout(bytes: number): number {
  return Math.min(300_000, 10_000 + Math.ceil(bytes / (1024 * 1024)) * 4000);
}

export async function downloadPublicMedia(url: string, maxBytes: number) {
  const signal = AbortSignal.timeout(mediaTransferTimeout(maxBytes));
  try {
    for (let redirects = 0; redirects <= 3; redirects += 1) {
      const response = await requestPublicHttps(url, { signal });
      if (response.status === 200) {
        return {
          bytes: await readBoundedBody(response, maxBytes),
          contentType: response.headers.get('content-type') || 'application/octet-stream'
        };
      }
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location || ![301, 302, 303, 307, 308].includes(response.status)) break;
      url = new URL(location, url).href;
    }
  } catch {
    return { error: 'Media download failed or exceeded the transfer limit.' };
  }
  return { error: 'Media download failed.' };
}
