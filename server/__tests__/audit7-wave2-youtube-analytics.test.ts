import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncHarness, setToday, sumField, type FixtureHandler } from './auditSyncHarness.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const channel = (lifetimeViews: number): FixtureHandler => (url) => {
  if (url.includes('/youtube/v3/channels')) {
    return { items: [{ id: 'UC1', snippet: { title: 'Ch' }, statistics: { subscriberCount: '500', viewCount: String(lifetimeViews) } }] };
  }
  return undefined;
};

describe('#115 YouTube dated analytics replace counter deltas for the days they cover', () => {
  it('imports dated views and likes+comments+shares per day, never reach, and is idempotent', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('w2-115-yt@beeloft.id', 'youtube');
    const fixture: FixtureHandler = (url) => {
      if (url.includes('youtubeanalytics.googleapis.com/v2/reports')) {
        return {
          columnHeaders: [{ name: 'day' }, { name: 'views' }, { name: 'likes' }, { name: 'comments' }, { name: 'shares' }],
          rows: [
            ['2026-12-01', 120, 8, 2, 1],
            ['2026-12-02', 80, 5, 0, 0]
          ]
        };
      }
      return channel(1_000_000)(url);
    };
    const note = await h.sync(fixture);
    await h.sync(fixture);

    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-12-01')).toMatchObject({ impressions: 120, interactions: 11 });
    expect(rows.find((r) => r.date === '2026-12-02')).toMatchObject({ impressions: 80, interactions: 5 });
    expect(sumField(rows, 'impressions')).toBe(200);
    expect(sumField(rows, 'interactions')).toBe(16);
    expect(sumField(rows, 'reach')).toBe(0);
    expect(note).toContain('2 days of dated YouTube Analytics');

    // The lifetime counter is still kept, named, outside the daily series.
    expect((await h.snapshot())?.totals.lifetime_views).toMatchObject({ value: 1_000_000, kind: 'lifetime' });
    // The request is made as the channel owner for an explicit range.
    const call = h.seenUrls.find((u) => u.includes('youtubeanalytics.googleapis.com'))!;
    expect(call).toContain('ids=channel==MINE');
    expect(call).toContain('dimensions=day');
    await h.app.close();
  });

  it('without the analytics scope the sync reports it and falls back to counter deltas', async () => {
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('w2-115-noscope@beeloft.id', 'youtube');
    const denied: (views: number) => FixtureHandler = (views) => (url) => {
      if (url.includes('youtubeanalytics.googleapis.com')) {
        return new Response('{"error":{"message":"insufficient scope"}}', { status: 403 });
      }
      return channel(views)(url);
    };
    await h.sync(denied(1_000_000));
    setToday('2026-12-02T10:00:00.000Z');
    const note = await h.sync(denied(1_000_050));
    expect(note).toContain('reconnect YouTube');
    expect(sumField(await h.series(), 'impressions')).toBe(50);
    await h.app.close();
  });

  it('an API-key connection never calls the Analytics API', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('w2-115-key@beeloft.id', 'youtube', { accessToken: 'apikey:KEY123' });
    await h.sync(channel(1000));
    expect(h.seenUrls.some((u) => u.includes('youtubeanalytics.googleapis.com'))).toBe(false);
    await h.app.close();
  });
});
