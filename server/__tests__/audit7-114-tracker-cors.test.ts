import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { buildApp } from '../app.js';
import { handleEdgeApiRequest } from '../cloudflare/edgeRouter.js';
import { buildEmbedTrackerScript } from '../services/trackerScript.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import { extractCookie } from './sqliteD1Helper.js';

interface CapturedFetch {
  url: string;
  init: Record<string, unknown>;
}

/**
 * Executes the shipped tracker script inside a sandbox that mimics a customer page
 * (https://shop.example) loading the collector from another origin.
 */
function runTrackerOnCustomerPage(opts: { withSendBeacon: boolean }) {
  const fetchCalls: CapturedFetch[] = [];
  const beaconCalls: Array<{ url: string; type: string }> = [];
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v)
  };
  const navigator: Record<string, unknown> = {};
  if (opts.withSendBeacon) {
    navigator.sendBeacon = (url: string, data: { type?: string }) => {
      beaconCalls.push({ url, type: String(data?.type ?? '') });
      return true;
    };
  }
  const sandbox: Record<string, unknown> = {
    document: {
      currentScript: { getAttribute: (name: string) => (name === 'data-key' ? 'bm_trk_test' : null) },
      referrer: '',
      addEventListener: () => undefined
    },
    location: { search: '?utm_source=news', pathname: '/pricing', hostname: 'shop.example' },
    localStorage: storage,
    sessionStorage: storage,
    history: {},
    navigator,
    URLSearchParams,
    URL,
    Blob,
    setTimeout,
    fetch: (url: string, init: Record<string, unknown>) => {
      fetchCalls.push({ url, init });
      return Promise.resolve({ ok: true });
    }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(buildEmbedTrackerScript('https://collector.example'), sandbox);
  return { fetchCalls, beaconCalls };
}

describe('Analytics Audit #1 (#114): default tracker delivers cross-origin pageviews', () => {
  it('sends exactly one credential-less CORS fetch per page load, with or without navigator.sendBeacon', () => {
    for (const withSendBeacon of [true, false]) {
      const { fetchCalls, beaconCalls } = runTrackerOnCustomerPage({ withSendBeacon });
      // A JSON Blob beacon is a credentialed CORS request that Chrome blocks against the wildcard preflight.
      expect(beaconCalls).toHaveLength(0);
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0].url).toBe('https://collector.example/s/collect');
      expect(fetchCalls[0].init.method).toBe('POST');
      expect(fetchCalls[0].init.credentials).toBe('omit');
      expect(fetchCalls[0].init.keepalive).toBe(true);
      expect(fetchCalls[0].init.mode).toBe('cors');
      expect(fetchCalls[0].init.headers).toEqual({ 'Content-Type': 'application/json' });
      const payload = JSON.parse(String(fetchCalls[0].init.body));
      expect(payload).toMatchObject({
        trackingKey: 'bm_trk_test',
        eventType: 'pageview',
        eventName: 'page_view',
        path: '/pricing',
        utmSource: 'news'
      });
    }
  });

  it('answers the cross-origin JSON preflight with a wildcard origin and no credentials, then stores one pageview (Node server)', async () => {
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo);
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { email: 'tracker-cors@beeloft.id', name: 'Tracker Owner', password: 'Password123!' }
    });
    expect(reg.statusCode).toBe(200);
    const cookie = extractCookie(reg.headers['set-cookie']);
    const blogId = Number(reg.json().primaryBlogId);
    const conn = await app.inject({
      method: 'GET',
      url: `/api/v2/settings/brands/connections?blogId=${blogId}`,
      headers: { cookie }
    });
    const trackingKey = String(conn.json().trackingKey);

    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/s/collect',
      headers: {
        origin: 'https://shop.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type'
      }
    });
    expect(preflight.statusCode).toBeLessThan(300);
    expect(preflight.headers['access-control-allow-origin']).toBe('*');
    expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();
    expect(String(preflight.headers['access-control-allow-headers']).toLowerCase()).toContain('content-type');

    const { fetchCalls } = runTrackerOnCustomerPage({ withSendBeacon: true });
    const sent = JSON.parse(String(fetchCalls[0].init.body));
    const post = await app.inject({
      method: 'POST',
      url: '/s/collect',
      headers: { origin: 'https://shop.example', 'content-type': 'application/json' },
      payload: { ...sent, trackingKey }
    });
    expect(post.statusCode).toBe(200);
    expect(post.headers['access-control-allow-origin']).toBe('*');
    expect(post.headers['access-control-allow-credentials']).toBeUndefined();

    const events = await repo.listWebEventsSince(blogId, new Date(Date.now() - 60000).toISOString(), 50);
    expect(events.filter((ev) => ev.eventName === 'page_view')).toHaveLength(1);

    // Dashboard API routes keep the credentialed trusted-origin policy.
    const apiPreflight = await app.inject({
      method: 'OPTIONS',
      url: '/api/v2/auth/login',
      headers: {
        origin: 'https://shop.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type'
      }
    });
    expect(apiPreflight.headers['access-control-allow-origin']).toBeUndefined();
    await app.close();
  });

  it('answers the public beacon preflight on the Cloudflare edge router without credentials', async () => {
    const res = await handleEdgeApiRequest(
      new Request('https://collector.example/s/collect', {
        method: 'OPTIONS',
        headers: {
          origin: 'https://shop.example',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type'
        }
      })
    );
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
    expect(String(res.headers.get('access-control-allow-headers')).toLowerCase()).toContain('content-type');
  });
});
