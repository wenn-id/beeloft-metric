import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DailyMetricPoint, NetworkKey } from '../types.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

type Harness = Awaited<ReturnType<typeof createSyncHarness>>;
const D1 = '2026-11-10';
const D2 = '2026-11-11';
const row = (date: string, patch: Partial<DailyMetricPoint>): DailyMetricPoint => ({
  date,
  impressions: 0,
  reach: 0,
  followers: 0,
  interactions: 0,
  clicks: 0,
  ...patch
});

async function seed(
  h: Harness,
  mode: 'REACH' | 'FOLLOWERS',
  series: Partial<Record<NetworkKey, DailyMetricPoint[]>>,
  connect: NetworkKey[] = []
) {
  const user = (await h.repo.getUserById(h.userId))!;
  const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
  brand.engagementRatioMode = mode;
  for (const net of [...(Object.keys(series) as NetworkKey[]), ...connect]) {
    brand.connections[net].connected = true;
    brand.connections[net].accountId = `${net}-acct`;
    brand.connections[net].accountHandle = `@${net}`;
  }
  user.workspace.metricsSeries[String(h.blogId)] = series as Record<string, DailyMetricPoint[]>;
  await h.repo.saveUser(user);
}

async function webEvent(h: Harness, id: string, eventType: 'pageview' | 'event', eventName: string) {
  await h.repo.insertWebEvent({
    id,
    blogId: h.blogId,
    visitorId: `v-${id}`,
    sessionId: `s-${id}`,
    eventType,
    path: '/',
    eventName,
    utmSource: null,
    utmMedium: null,
    referrer: null,
    countryCode: 'ID',
    countryName: 'Indonesia',
    createdAt: `${D1}T12:00:00.000Z`
  });
}

async function engagement(h: Harness, network = 'brandSummary') {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=${network}&dateFrom=${D1}&dateTo=${D2}`,
    headers: { cookie: h.cookie }
  });
  expect(res.statusCode).toBe(200);
  const data = res.json().data as {
    kpis: Array<{ id: string; label: string; value: string; deltaText: string }>;
    engagement: {
      organicSocial: { rate: number | null; numerator: number; denominator: number | null; uncoveredInteractions: number } | null;
      web: { rate: number | null } | null;
      paid: { rate: number | null; numerator: number } | null;
    };
  };
  return { kpi: data.kpis.find((k) => k.id === 'engagement')!, sets: data.engagement };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('#126 engagement pairs numerator and denominator from the same set, dates and coverage', () => {
  it('REACH mode: 10/100 on day one and 90 interactions without reach on day two is 10%, not 100%', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('eng-126-a@example.com', 'instagram');
    await seed(h, 'REACH', {
      instagram: [row(D1, { interactions: 10, reach: 100 }), row(D2, { interactions: 90 })]
    });
    for (const network of ['brandSummary', 'instagram']) {
      const { kpi, sets } = await engagement(h, network);
      expect(kpi.value).toBe('10.00%');
      expect(kpi.label).toBe('Social Engagement Rate (by daily reach)');
      expect(kpi.deltaText).toContain('10 interactions ÷ 100 daily reach');
      expect(kpi.deltaText).toContain('covers 1 of 2 days with interactions');
      expect(sets.organicSocial).toMatchObject({ numerator: 10, denominator: 100, uncoveredInteractions: 90 });
    }
  });

  it('REACH mode: when day two did reach 900 the two-day ratio is 100/1,000 = 10%', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('eng-126-b@example.com', 'instagram');
    await seed(h, 'REACH', {
      instagram: [row(D1, { interactions: 10, reach: 100 }), row(D2, { interactions: 90, reach: 900 })]
    });
    const { kpi } = await engagement(h);
    expect(kpi.value).toBe('10.00%');
    expect(kpi.deltaText).toContain('100 interactions ÷ 1,000 daily reach');
    expect(kpi.deltaText).not.toContain('covers');
  });

  it('REACH mode with no measured reach at all is unavailable, not a followers ratio under the same label', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('eng-126-c@example.com', 'instagram');
    await seed(h, 'REACH', {
      instagram: [row(D1, { interactions: 10, followers: 100, followersObserved: true })]
    });
    const { kpi } = await engagement(h, 'instagram');
    expect(kpi.value).toBe('—');
    expect(kpi.deltaText).toContain('daily reach unavailable');
  });

  it('FOLLOWERS mode: 10 interactions on 100 followers stay 10% when Meta Ads adds 90 clicks', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('eng-126-d@example.com', 'instagram');
    await seed(h, 'FOLLOWERS', {
      instagram: [row(D1, { interactions: 10, followers: 100, followersObserved: true })],
      metaAds: [row(D1, { impressions: 1000, clicks: 90, interactions: 90 })]
    });
    const { kpi, sets } = await engagement(h);
    expect(kpi.value).toBe('10.00%');
    expect(kpi.label).toBe('Social Engagement Rate (by followers)');
    expect(kpi.deltaText).toContain('10 interactions ÷ 100 followers');
    expect(kpi.deltaText).toContain('Paid: 9.00% of impressions');
    expect(sets.paid).toMatchObject({ numerator: 90, rate: 9 });
  });

  it('a web-only brand at 10 interactions / 100 pageviews stays 10% after an empty LinkedIn or Instagram connection', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('eng-126-e@example.com', 'instagram');
    for (let i = 0; i < 100; i += 1) await webEvent(h, `pv-${i}`, 'pageview', 'page_view');
    for (let i = 0; i < 10; i += 1) await webEvent(h, `ev-${i}`, 'event', 'signup');

    await seed(h, 'REACH', {}, ['web']);
    const before = await engagement(h);
    expect(before.kpi.value).toBe('10.00%');
    expect(before.kpi.label).toBe('Website Engagement Rate (by pageviews)');

    await seed(h, 'REACH', {}, ['web', 'linkedin']);
    expect((await engagement(h)).kpi.value).toBe('10.00%');

    await seed(h, 'REACH', {}, ['web', 'linkedin', 'instagram']);
    const after = await engagement(h);
    expect(after.kpi.value).toBe('10.00%');
    expect(after.kpi.label).toBe('Website Engagement Rate (by pageviews)');
    expect(after.sets.web?.rate).toBe(10);
  });
});
