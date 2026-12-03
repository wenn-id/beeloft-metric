import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPostRow } from '../services/postMetrics.js';
import { upsertTopPosts } from '../services/socialTransport.js';
import type { EvolutionPostRow, PlannerPost } from '../types.js';
import { createSyncHarness, setToday, type FixtureHandler } from './auditSyncHarness.js';

/**
 * Issue #135: "Top performing posts" was a lifetime, workspace-wide list keyed by a bare row id.
 * - a 45-day-old post showed in a 30-day report,
 * - two brands connecting one Instagram account overwrote each other's rows,
 * - a planner publish and the later import of the same post were two rows,
 * - 120 newer posts on another brand evicted a brand's only post.
 */
describe('audit #135: post inventory identity, window filter and per-brand retention', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const ig = (media: unknown[]): FixtureHandler => (url) => {
    if (url.includes('fields=followers_count,username')) return { followers_count: 1000, username: 'ig' };
    if (url.includes('/media?fields=')) return { data: media };
    if (url.includes('/insights?')) return new Response('{}', { status: 400 });
    return undefined;
  };

  async function addBrand(h: Awaited<ReturnType<typeof createSyncHarness>>, name: string): Promise<number> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: { cookie: h.cookie },
      payload: { name, timezone: 'UTC' }
    });
    expect(res.statusCode).toBe(200);
    const ws = await h.workspace();
    return ws.brands.find((b) => b.name === name)!.blogId;
  }

  const importedRow = (blogId: number, mediaId: string, timestamp: string, likes: number): EvolutionPostRow =>
    buildPostRow(
      {
        id: `ext-ig-${mediaId}`,
        blogId,
        network: 'instagram',
        title: `Post ${mediaId}`,
        publishedAt: timestamp.slice(0, 10),
        publishedTime: timestamp,
        format: 'IMAGE'
      },
      { interactions: likes, interactionKinds: ['likes'], source: 'instagram:/{ig-user-id}/media', observedAt: timestamp }
    );

  it('a post published 45 days ago is not a top post of the 30-day summary', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a135-window@beeloft.id', 'instagram');
    await h.sync(
      ig([
        { id: 'old45', caption: 'Published 45 days ago', timestamp: '2026-10-19T05:00:00+0000', like_count: 900, comments_count: 100 }
      ])
    );
    expect(await h.posts()).toHaveLength(1); // still stored: only the report window excludes it

    const summary = (await h.summary(30)) as unknown as { topPosts: unknown[]; topPostsBasis?: string };
    expect(summary.topPosts).toHaveLength(0);
    expect(summary.topPostsBasis).toBe('published_in_window');

    const brandSummary = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=brandSummary&days=30`,
      headers: { cookie: h.cookie }
    });
    expect(brandSummary.json().data.topPosts).toHaveLength(0);

    // a custom range that contains the publication day lists it
    const wide = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=instagram&dateFrom=2026-10-01&dateTo=2026-10-31`,
      headers: { cookie: h.cookie }
    });
    expect(wide.json().data.topPosts).toHaveLength(1);
    await h.app.close();
  });

  it('two brands connecting the same Instagram account each keep their own row of the same post', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a135-brands@beeloft.id', 'instagram');
    const blogB = await addBrand(h, 'Second brand');
    const user = (await h.repo.getUserById(h.userId))!;
    for (const brand of user.workspace.brands) {
      brand.connections.instagram.connected = true;
      brand.connections.instagram.accountId = 'ig-shared-1';
    }
    const ts = '2026-12-01T05:00:00+0000';
    upsertTopPosts(user.workspace, [importedRow(h.blogId, 'shared1', ts, 10)]);
    upsertTopPosts(user.workspace, [importedRow(blogB, 'shared1', ts, 10)]);
    await h.repo.saveUser(user);

    const rows = (await h.workspace()).topPosts.filter((p) => p.providerPostId === 'shared1');
    expect(rows.map((r) => r.blogId).sort()).toEqual([h.blogId, blogB].sort());
    expect(rows.every((r) => r.accountId === 'ig-shared-1')).toBe(true);

    for (const blogId of [h.blogId, blogB]) {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v2/evolution/summary?blogId=${blogId}&network=instagram&days=30`,
        headers: { cookie: h.cookie }
      });
      expect(res.json().data.topPosts).toHaveLength(1);
    }
    await h.app.close();
  });

  it('a planner publish and the later import of the same Instagram post are one row', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a135-merge@beeloft.id', 'instagram');
    const { recordPublishedDeliveries } = await import('../services/postInventory.js');
    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.connections.instagram.connected = true;
    brand.connections.instagram.accountId = 'acct-1';
    const post: Pick<PlannerPost, 'id' | 'blogId' | 'text' | 'media'> = {
      id: 'pl-1',
      blogId: h.blogId,
      text: 'Launch day',
      media: []
    };
    recordPublishedDeliveries(user.workspace, {
      blogId: post.blogId,
      plannerPostId: post.id,
      rowIdStem: `tp-${post.id}`,
      text: post.text,
      media: post.media,
      deliveries: [
        { network: 'instagram', status: 'PUBLISHED', attemptedAt: '2026-12-02T03:00:00.000Z', providerPostId: '17900001' }
      ],
      fallbackIso: '2026-12-02T03:00:00.000Z'
    });
    await h.repo.saveUser(user);
    expect(await h.posts()).toHaveLength(1);

    await h.sync(
      ig([{ id: '17900001', caption: 'Launch day', timestamp: '2026-12-02T03:00:04+0000', like_count: 40, comments_count: 2 }])
    );
    const rows = await h.posts();
    expect(rows).toHaveLength(1);
    expect(rows[0].providerPostId).toBe('17900001');
    expect(rows[0].plannerPostId).toBe('pl-1');
    expect(rows[0].interactions).toBe(42);
    expect((await h.summary(30)).topPosts).toHaveLength(1);
    await h.app.close();
  });

  it("120 newer posts on another brand do not evict a brand's only post", async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a135-evict@beeloft.id', 'instagram');
    const blogB = await addBrand(h, 'Busy brand');
    const user = (await h.repo.getUserById(h.userId))!;
    user.workspace.brands.find((b) => b.blogId === h.blogId)!.connections.instagram.connected = true;
    upsertTopPosts(user.workspace, [importedRow(h.blogId, 'only1', '2026-11-20T05:00:00+0000', 5)]);
    const busy = Array.from({ length: 120 }, (_, i) =>
      importedRow(blogB, `busy${i}`, new Date(Date.parse('2026-11-21T00:00:00Z') + i * 3600000).toISOString(), 500 + i)
    );
    for (let i = 0; i < busy.length; i += 15) upsertTopPosts(user.workspace, busy.slice(i, i + 15));
    await h.repo.saveUser(user);

    const ws = await h.workspace();
    expect(ws.topPosts.filter((p) => p.blogId === h.blogId).map((p) => p.id)).toEqual(['ext-ig-only1']);
    // the busy brand is bounded on its own, and the trim is recorded as its retained range
    const busyRows = ws.topPosts.filter((p) => p.blogId === blogB);
    expect(busyRows.length).toBeLessThan(120);
    expect(busyRows.length).toBeGreaterThanOrEqual(60);
    expect(ws.metricSnapshots?.[String(blogB)]?.instagram?.postInventory?.retainedFrom).toBeTruthy();
    expect((await h.summary(30)).topPosts).toHaveLength(1);
    await h.app.close();
  });

  it('the publication day follows the brand timezone (Dec 1 18:00Z is Dec 2 in Asia/Jakarta)', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a135-tz@beeloft.id', 'instagram');
    const user = (await h.repo.getUserById(h.userId))!;
    user.workspace.brands.find((b) => b.blogId === h.blogId)!.timezone = 'Asia/Jakarta';
    await h.repo.saveUser(user);
    await h.sync(ig([{ id: 'tz1', caption: 'Late', timestamp: '2026-12-01T18:00:00+0000', like_count: 1, comments_count: 0 }]));
    const day = async (d: string) =>
      (
        await h.app.inject({
          method: 'GET',
          url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=instagram&dateFrom=${d}&dateTo=${d}`,
          headers: { cookie: h.cookie }
        })
      ).json().data.topPosts as Array<{ publishedAt: string }>;
    expect(await day('2026-12-01')).toHaveLength(0);
    const dec2 = await day('2026-12-02');
    expect(dec2).toHaveLength(1);
    expect(dec2[0].publishedAt).toBe('2026-12-02');
    await h.app.close();
  });
});
