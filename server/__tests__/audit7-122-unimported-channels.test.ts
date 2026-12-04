import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncBrandChannelMetrics } from '../services/socialSync.js';
import { recordInitialMetricSnapshot } from '../services/socialTransport.js';
import { importsMetric } from '../services/metricCoverage.js';
import { createSyncHarness, setToday, type FixtureHandler } from './auditSyncHarness.js';
import type { NetworkKey } from '../types.js';

type Kpi = { id: string; value: unknown; deltaText: string };

async function summaryFor(h: Awaited<ReturnType<typeof createSyncHarness>>, network: string) {
  const r = await h.app.inject({
    method: 'GET',
    url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=${network}&days=30`,
    headers: { cookie: h.cookie }
  });
  expect(r.statusCode).toBe(200);
  return r.json().data as {
    kpis: Kpi[];
    series: unknown[];
    metricAvailability?: Record<string, string>;
    analyticsNotice?: string | null;
    unavailableChannels?: Array<{ network: string; metrics: string[] }>;
  };
}

async function connect(h: Awaited<ReturnType<typeof createSyncHarness>>, networks: NetworkKey[]) {
  const user = (await h.repo.getUserById(h.userId))!;
  const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
  for (const n of networks) {
    brand.connections[n].connected = true;
    brand.connections[n].verified = true;
  }
  await h.repo.saveUser(user);
}

describe('audit #122: channels without an analytics import show unavailable, not measured zeros', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  for (const network of ['linkedin'] as NetworkKey[]) {
    it(`${network} (member-only): impressions, reach and engagement are unavailable instead of 0`, async () => {
      setToday('2026-12-03T10:00:00.000Z');
      const h = await createSyncHarness(`a122-${network.toLowerCase()}@beeloft.id`, network);
      // zero-filled connect-day row, as the connect flow writes it
      const user = (await h.repo.getUserById(h.userId))!;
      const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
      brand.connections[network].connected = true;
      recordInitialMetricSnapshot(user.workspace, brand, network, 0);
      await h.repo.saveUser(user);

      const data = await summaryFor(h, network);
      const kpi = (id: string) => data.kpis.find((k) => k.id === id)!;
      expect(kpi('impressions').value).toBe('—');
      expect(kpi('reach').value).toBe('—');
      expect(kpi('engagement').value).toBe('—');
      expect(kpi('followers').value).toBe('—');
      expect(kpi('impressions').deltaText).toContain('Not imported');
      expect(data.series).toEqual([]);
      expect(data.metricAvailability).toMatchObject({ impressions: 'unavailable', reach: 'unavailable', followers: 'unavailable' });
      expect(data.analyticsNotice).toBeTruthy();
      await h.app.close();
    });
  }

  it('LinkedIn sync verifies the profile but says analytics are unavailable', async () => {
    const h = await createSyncHarness('a122-li-sync@beeloft.id', 'linkedin');
    const note = await h.sync((url) => (url.includes('/v2/userinfo') ? { sub: 'abc', name: 'Member' } : undefined));
    expect(note).not.toBe('LinkedIn profile verified');
    expect(note).toContain('analytics unavailable');
    expect((await h.snapshot())?.lastSync).toMatchObject({ status: 'partial' });
    await h.app.close();
  });

  it('GMB without locations and TikTok Ads without Marketing API advertiser ID report actionable partial notices (never fake zeros)', async () => {
    const h = await createSyncHarness('a122-skip@beeloft.id', 'gmb');
    await connect(h, ['gmb', 'tiktokAds']);
    await h.repo.saveOAuthCredential({
      blogId: h.blogId,
      userId: h.userId,
      network: 'tiktokAds',
      accessToken: 'consumer-token',
      refreshToken: null,
      expiresAt: null,
      accountId: 'open-id-non-numeric',
      accountHandle: '@consumer',
      updatedAt: '2026-12-03T10:00:00.000Z'
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 403 }));
    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    const result = await syncBrandChannelMetrics({ repo: h.repo, workspace: user.workspace, brand });
    expect(result.details.gmb).toContain('without an accessible location');
    expect(result.details.tiktokAds).toContain('TIKTOK_ADS_APP_ID');
    expect(result.partialNetworks).toEqual(expect.arrayContaining(['gmb', 'tiktokAds']));
    expect(user.workspace.metricsSeries[String(h.blogId)]?.gmb ?? []).toEqual([]);
    expect(user.workspace.metricsSeries[String(h.blogId)]?.tiktokAds ?? []).toEqual([]);
    await h.app.close();
  });

  it('TikTok Ads on the same 100-follower profile does not add 100 twice to the brand audience', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a122-ttads@beeloft.id', 'tiktok');
    const tiktok: FixtureHandler = (url) => {
      if (url.includes('/v2/user/info/')) return { data: { user: { follower_count: 100 } } };
      if (url.includes('/v2/video/list/')) return { data: { videos: [] } };
      return undefined;
    };
    await h.sync(tiktok);
    // pre-fix connect flow seeded the consumer follower count on the ad channel
    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.connections.tiktokAds.connected = true;
    user.workspace.metricsSeries[String(h.blogId)].tiktokAds = [
      { date: '2026-12-03', impressions: 0, reach: 0, followers: 100, interactions: 0, clicks: 0 }
    ];
    await h.repo.saveUser(user);
    expect(importsMetric('tiktokAds', 'followers')).toBe(false);
    const data = await summaryFor(h, 'brandSummary');
    expect(data.kpis.find((k) => k.id === 'followers')!.value).toBe(100);
    expect(data.unavailableChannels?.map((u) => u.network)).toContain('tiktokAds');
    expect(data.analyticsNotice).toContain('followers');
    await h.app.close();
  });

  it('Threads imports dated daily views and the follower count; reach and engagement stay unavailable', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a122-threads@beeloft.id', 'threads');
    const note = await h.sync((url) => {
      if (url.includes('/me/threads?fields=')) return { data: [] };
      if (url.includes('/me/threads_insights?metric=views')) {
        return {
          data: [{
            name: 'views',
            period: 'day',
            values: [
              { value: 400, end_time: '2026-12-01T08:00:00+0000' },
              { value: 200, end_time: '2026-12-02T08:00:00+0000' }
            ]
          }]
        };
      }
      if (url.includes('/me/threads_insights?metric=followers_count')) {
        return { data: [{ name: 'followers_count', period: 'day', total_value: { value: 321 } }] };
      }
      return undefined;
    });
    expect(note).not.toBe('0 Threads synced');
    const rows = await h.series();
    // #129: a period ending Dec 1 08:00Z is the provider (Pacific) day of Nov 30.
    expect(rows.find((r) => r.date === '2026-11-30')?.impressions).toBe(400);
    expect(rows.find((r) => r.date === '2026-12-01')?.impressions).toBe(200);
    const data = await summaryFor(h, 'threads');
    const kpi = (id: string) => data.kpis.find((k) => k.id === id)!;
    expect(kpi('impressions').value).toBe(600);
    expect(kpi('followers').value).toBe(321);
    expect(kpi('reach').value).toBe('—');
    expect(kpi('engagement').value).toBe('—');
    expect(data.metricAvailability).toMatchObject({ impressions: 'imported', reach: 'unavailable', interactions: 'unavailable' });
    await h.app.close();
  });

  it('Threads without insights access: posts sync, daily views are reported unavailable (no zeros written)', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a122-threads-denied@beeloft.id', 'threads');
    const note = await h.sync((url) => (url.includes('/me/threads?fields=') ? { data: [] } : undefined));
    expect(note).toContain('partial sync');
    expect(await h.series()).toEqual([]);
    expect((await h.snapshot())?.lastSync?.unavailable).toEqual(expect.arrayContaining(['daily views', 'followers']));
    await h.app.close();
  });
});
