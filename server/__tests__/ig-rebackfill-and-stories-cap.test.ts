import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncHarness, setToday, type FixtureHandler } from './auditSyncHarness.js';
import { continuePostInventory } from '../services/postInventory.js';
import type { EvolutionPostRow } from '../types.js';

describe('Instagram rebackfill gap recovery, story cap isolation, and archive notice', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('excludes ephemeral story rows from continuePostInventory maxRows cap', async () => {
    const nowIso = '2026-12-08T05:00:00.000Z';
    const storyExtra: EvolutionPostRow[] = Array.from({ length: 320 }, (_, i) => ({
      id: `ext-ig-st-${i}`,
      providerPostId: `st-${i}`,
      blogId: 900001,
      network: 'instagram',
      title: `Story ${i}`,
      publishedAt: '2026-12-06',
      publishedTime: '2026-12-06T08:00:00.000Z',
      format: 'Story',
      contentKind: 'story',
      impressions: 100,
      reach: 90,
      clicks: null,
      interactions: 1,
      engagementRate: null
    }));

    const workspace = { topPosts: [], metricSnapshots: {} } as unknown as Parameters<typeof continuePostInventory>[0]['workspace'];
    const fetchPage = vi.fn(async () => ({
      items: [{ id: 'older-post-1', timestamp: '2026-11-20T10:00:00.000Z' }],
      next: null
    }));

    const older = await continuePostInventory({
      workspace,
      blogId: 900001,
      network: 'instagram',
      nowIso,
      firstPage: {
        items: [{ id: 'newest-1', timestamp: '2026-12-07T10:00:00.000Z' }],
        next: 'after=page2'
      },
      fetchPage,
      timeOf: (x) => x.timestamp,
      idOf: (x) => x.id,
      extraPosts: storyExtra
    });

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(older.map((x) => x.id)).toEqual(['older-post-1']);
  });

  it('heals mid-history gap on rebackfill=1, upgrades legacy rows, preserves D1 insights, captures >15 active stories, and reports archivedSince', async () => {
    setToday('2026-12-08T05:00:00.000Z');
    const h = await createSyncHarness('ig-rebackfill@beeloft.id', 'instagram');

    // Build 30 feed items inside the inclusive 30-day window (2026-11-09..2026-12-08)
    const feedItems = Array.from({ length: 30 }, (_, i) => {
      const ts = new Date(Date.parse('2026-12-08T02:00:00.000Z') - i * 24 * 3600000).toISOString();
      const isReel = i % 2 === 1;
      return {
        id: `m${i + 1}`,
        caption: `Post ${i + 1}`,
        media_type: isReel ? 'VIDEO' : 'CAROUSEL_ALBUM',
        media_product_type: isReel ? 'REELS' : 'FEED',
        timestamp: ts,
        like_count: 10 + i,
        comments_count: 2
      };
    });

    let serveOnlyNewest15 = true;

    // 20 active stories (must NOT truncate at 15!)
    const activeStories = Array.from({ length: 20 }, (_, i) => ({
      id: `st_${i + 1}`,
      caption: `Story ${i + 1}`,
      media_type: 'IMAGE',
      timestamp: new Date(Date.parse('2026-12-07T12:00:00.000Z') + i * 1800000).toISOString()
    }));

    const fixture: FixtureHandler = (url) => {
      if (url.includes('fields=followers_count,username')) {
        return { followers_count: 2500, username: 'umkm_ig' };
      }
      if (url.includes('/media?fields=')) {
        const source = serveOnlyNewest15 ? feedItems.slice(0, 15) : feedItems;
        const u = new URL(url);
        const after = u.searchParams.get('after');
        const lim = Number(u.searchParams.get('limit') || '15');
        const start = after ? Number(after) : 0;
        const slice = source.slice(start, start + lim);
        const nextIdx = start + slice.length;
        return {
          data: slice,
          paging:
            nextIdx < source.length
              ? {
                  cursors: { after: String(nextIdx) },
                  next: `https://graph.facebook.com/v25.0/x/media?limit=${lim}&after=${nextIdx}`
                }
              : {}
        };
      }
      if (url.includes('/stories?fields=')) {
        return { data: activeStories };
      }
      const stMatch = url.match(/\/(st_\d+)\/insights\?/);
      if (stMatch) {
        const num = Number(stMatch[1].replace('st_', ''));
        return {
          data: [
            { name: 'reach', values: [{ value: 100 + num }] },
            { name: 'views', values: [{ value: 140 + num }] },
            { name: 'replies', values: [{ value: 1 }] }
          ]
        };
      }
      const mMatch = url.match(/\/(m\d+)\/insights\?/);
      if (mMatch) {
        return {
          data: [
            { name: 'reach', values: [{ value: 500 }] },
            { name: 'views', values: [{ value: 750 }] },
            { name: 'saved', values: [{ value: 12 }] },
            { name: 'shares', values: [{ value: 4 }] }
          ]
        };
      }
      if (url.includes('/insights?')) return new Response('{}', { status: 400 });
      return undefined;
    };

    // Initial sync saves ONLY m1..m15 (so m16..m28 truly do not exist yet in post_inventory!).
    await h.sync(fixture);
    serveOnlyNewest15 = false;
    const owner = (await h.repo.getUserById(h.userId))!;
    owner.workspace.topPosts = [];
    owner.workspace.metricSnapshots![String(h.blogId)]!.instagram!.postInventory = {
      coveredFrom: '2026-08-27T10:00:00.000Z',
      newestSeen: '2026-12-08T02:00:00.000Z',
      cursor: 'after=999',
      complete: false,
      updatedAt: '2026-12-04T17:04:00.000Z'
    };
    await h.repo.saveUser(owner);
    // Seed an older Dec 4 story and legacy measured m29 in D1 post_inventory
    await h.repo.upsertPostInventory(h.userId, [
      {
        id: 'ext-ig-st_old',
        providerPostId: 'st_old',
        blogId: h.blogId,
        network: 'instagram',
        title: 'Archived Dec 4 Story',
        publishedAt: '2026-12-04',
        publishedTime: '2026-12-04T06:00:00.000Z',
        format: 'Story',
        contentKind: 'story',
        impressions: 200,
        reach: 180,
        clicks: null,
        interactions: 2,
        engagementRate: null,
        metricsSource: 'instagram:/stories/insights',
        observedAt: '2026-12-04T10:00:00.000Z'
      },
      {
        id: 'ext-ig-m29',
        providerPostId: 'm29',
        blogId: h.blogId,
        network: 'instagram',
        title: 'Legacy Post 29',
        publishedAt: feedItems[28].timestamp.slice(0, 10),
        publishedTime: feedItems[28].timestamp,
        format: 'CAROUSEL_ALBUM',
        impressions: 12345,
        impressionsUnit: 'views',
        reach: 9999,
        clicks: null,
        interactions: 99,
        saved: 44,
        shares: 11,
        engagementRate: null,
        metricsSource: 'instagram:/{media-id}/insights',
        observedAt: '2026-12-04T13:55:00.000Z'
      }
    ]);

    // Call POST /api/v2/brands/:blogId/sync?network=instagram&rebackfill=1
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const res = fixture(String(input));
      if (res instanceof Response) return res;
      if (res !== undefined) {
        return new Response(JSON.stringify(res), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      // Without rebackfill=1, stale coveredFrom=2026-08-27 skips m16..m28
      const normalSync = await h.app.inject({
        method: 'POST',
        url: `/api/v2/brands/${h.blogId}/sync?network=instagram`,
        headers: { cookie: h.cookie }
      });
      expect(normalSync.statusCode).toBe(200);
      const beforeRows = await h.repo.listPostInventory(h.blogId, { network: 'instagram', limit: 2000 });
      expect(beforeRows.filter((r) => r.contentKind !== 'story')).toHaveLength(16); // only m1..m15 + legacy m29

      // With rebackfill=1, the entire hole m16..m28 + m30 is recovered!
      const reback = await h.app.inject({
        method: 'POST',
        url: `/api/v2/brands/${h.blogId}/sync?network=instagram&rebackfill=1`,
        headers: { cookie: h.cookie }
      });
      expect(reback.statusCode).toBe(200);
    } finally {
      globalThis.fetch = origFetch;
    }

    const stored = await h.repo.listPostInventory(h.blogId, { network: 'instagram', limit: 2000 });
    const feedStored = stored.filter((r) => r.contentKind !== 'story');
    const storyStored = stored.filter((r) => r.contentKind === 'story');

    // All 30 feed items present (15 posts + 15 reels)
    expect(feedStored).toHaveLength(30);
    // Legacy m29 upgraded to contentKind='post' & format='Carousel' AND kept its previously measured reach=9999 / views=12345!
    const m29 = feedStored.find((r) => r.providerPostId === 'm29');
    expect(m29?.contentKind).toBe('post');
    expect(m29?.format).toBe('Carousel');
    expect(m29?.reach).toBe(9999);
    expect(m29?.impressions).toBe(12345);
    expect(m29?.saved).toBe(44);

    // All 20 active stories + 1 archived Dec 4 story = 21 stories saved (no 15-story truncation!)
    expect(storyStored).toHaveLength(21);

    // Deep dive endpoint reports accurate counts & archivedSince='2026-12-04'
    const ddRes = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=instagram&days=30`,
      headers: { cookie: h.cookie }
    });
    expect(ddRes.statusCode).toBe(200);
    const dd = ddRes.json().data;
    expect(dd.contentGroups.posts.summary.count).toBe(15);
    expect(dd.contentGroups.reels.summary.count).toBe(15);
    expect(dd.contentGroups.stories.summary.count).toBe(21);
    expect(dd.contentGroups.stories.archivedSince).toBe('2026-12-04');

    await h.app.close();
  });
});
