import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncHarness, setToday, type FixtureHandler } from './auditSyncHarness.js';

/**
 * Issue #138: every connector read one page of recent posts and never followed the cursor, so a
 * post beyond the page limit could never be ranked. Example from the issue: 16 Instagram posts in
 * 7 days, the 16th with reach 10,000.
 */
describe('audit #138: post inventory follows provider cursors in bounded steps', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  type Summary = {
    topPosts: Array<{ id: string; reach: number | null; providerPostId?: string }>;
    topPostsCoverage?: Array<{ network: string; status: string; coveredFrom: string | null }>;
    topPostsNotice?: string | null;
  };
  const summaryOf = async (h: Awaited<ReturnType<typeof createSyncHarness>>, query: string) =>
    (
      await h.app.inject({
        method: 'GET',
        url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=instagram&${query}`,
        headers: { cookie: h.cookie }
      })
    ).json().data as Summary;

  /** n posts, newest first, one every `stepHours`; pages of 15 with Graph-style `paging`. */
  const igPaged = (
    posts: Array<{ id: string; timestamp: string }>,
    reachOf: (id: string) => number,
    opts: { failAfter?: string } = {}
  ): FixtureHandler => (url) => {
    if (url.includes('fields=followers_count,username')) return { followers_count: 1000, username: 'ig' };
    if (url.includes('/media?fields=')) {
      const after = new URL(url).searchParams.get('after');
      if (after && after === opts.failAfter) return new Response('{"error":{"message":"bad cursor"}}', { status: 400 });
      const start = after ? Number(after) : 0;
      const slice = posts.slice(start, start + 15).map((p) => ({ ...p, caption: p.id, like_count: 1, comments_count: 0 }));
      const next = start + 15 < posts.length;
      return {
        data: slice,
        paging: next
          ? {
              cursors: { after: String(start + 15) },
              next: `https://graph.facebook.com/v25.0/x/media?access_token=SHOULD_NOT_BE_STORED&limit=15&after=${start + 15}`
            }
          : { cursors: { after: String(start + slice.length) } }
      };
    }
    const m = url.match(/\/([^/?]+)\/insights\?metric=reach/);
    if (m && !url.includes('period=day')) return { data: [{ name: 'reach', values: [{ value: reachOf(m[1]) }] }] };
    if (url.includes('/insights?')) return new Response('{}', { status: 400 });
    return undefined;
  };

  const series = (count: number, newest: string, stepHours: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `p${i + 1}`,
      timestamp: new Date(Date.parse(newest) - i * stepHours * 3600000).toISOString().replace('.000Z', '+0000')
    }));

  it('16 Instagram posts in 7 days: the 16th (reach 10,000) is imported, measured and ranked', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a138-ig16@beeloft.id', 'instagram');
    const posts = series(16, '2026-12-03T06:00:00.000Z', 10); // p16 = 2026-11-27T00:00Z
    const fixture = igPaged(posts, (id) => (id === 'p16' ? 10000 : 100));

    await h.sync(fixture);
    expect((await h.posts()).map((p) => p.providerPostId)).toContain('p16');
    const state = (await h.snapshot())?.postInventory;
    expect(state?.complete).toBe(true);
    expect(state?.cursor).toBeNull();
    expect(state?.coveredFrom).toBe('2026-11-27T00:00:00.000Z');

    // the insights budget (8 per sync) reaches every stored post over the next syncs
    await h.sync(fixture);
    await h.sync(fixture);
    const ranked = (await summaryOf(h, 'days=7')).topPosts;
    expect(ranked).toHaveLength(16);
    expect(ranked.find((p) => p.providerPostId === 'p16')?.reach).toBe(10000);
    const s = await summaryOf(h, 'days=7');
    expect(s.topPostsCoverage).toEqual([{ network: 'instagram', status: 'complete', coveredFrom: null }]);
    expect(s.topPostsNotice ?? null).toBeNull();
    // counter readings still come from the newest page only (15 objects)
    expect(Object.keys((await h.snapshot())?.objects ?? {}).filter((k) => k.startsWith('media:'))).toHaveLength(15);
    await h.app.close();
  });

  it('a long history is read 2 continuation pages per sync, and the ranking is reported incomplete until then', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a138-bounded@beeloft.id', 'instagram');
    const posts = series(80, '2026-12-03T06:00:00.000Z', 6); // 4 posts a day, 20 days deep
    const fixture = igPaged(posts, () => 100);
    const mediaCalls = () => h.seenUrls.filter((u) => u.includes('/media?fields=')).length;

    await h.sync(fixture);
    expect(mediaCalls()).toBe(3); // newest page + 2 older pages, not the whole history
    expect(await h.posts()).toHaveLength(45);
    let state = (await h.snapshot())?.postInventory;
    expect(state?.complete).toBe(false);
    expect(state?.cursor).toBe('after=45');
    expect(JSON.stringify(state)).not.toContain('SHOULD_NOT_BE_STORED');
    expect(state?.coveredFrom).toBe(new Date(Date.parse('2026-12-03T06:00:00.000Z') - 44 * 6 * 3600000).toISOString());

    // 30-day window: coverage only reaches back ~11 days -> flagged incomplete with the covered day
    const partial = await summaryOf(h, 'days=30');
    expect(partial.topPostsCoverage?.[0]).toMatchObject({ network: 'instagram', status: 'partial' });
    expect(partial.topPostsCoverage?.[0].coveredFrom).toBe('2026-11-23');
    expect(partial.topPostsNotice).toContain('incomplete');
    // a window that starts after the covered day is complete
    const recent = await summaryOf(h, 'days=7');
    expect(recent.topPostsCoverage?.[0].status).toBe('complete');
    expect(recent.topPostsNotice ?? null).toBeNull();

    // next sync resumes from the stored cursor (no re-read of pages 2-3) and continues into dedicated post_inventory beyond 60 rows
    await h.sync(fixture);
    expect(mediaCalls()).toBe(6); // newest page + pages 4-5 (2 continuation pages per sync)
    state = (await h.snapshot())?.postInventory;
    expect(state?.cursor).toBe('after=75');
    expect(await h.posts()).toHaveLength(60); // workspace JSON mirror stays bounded at 60 rows
    expect((await summaryOf(h, 'days=30')).topPosts).toHaveLength(75); // dedicated post_inventory serves all 75 rows
    await h.app.close();
  });

  it('a rejected stored cursor restarts from the newest page instead of claiming coverage', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a138-cursor@beeloft.id', 'instagram');
    const posts = series(80, '2026-12-03T06:00:00.000Z', 6);
    await h.sync(igPaged(posts, () => 100));
    expect((await h.snapshot())?.postInventory?.cursor).toBe('after=45');

    await h.sync(igPaged(posts, () => 100, { failAfter: '45' }));
    const state = (await h.snapshot())?.postInventory;
    expect(state?.cursor).toBe('after=15');
    expect(state?.complete).toBe(false);
    // coverage is reduced to what the newest page proves
    expect(state?.coveredFrom).toBe(new Date(Date.parse('2026-12-03T06:00:00.000Z') - 14 * 6 * 3600000).toISOString());
    await h.app.close();
  });

  it('X: the next page is requested with pagination_token and its tweets are stored', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a138-x@beeloft.id', 'twitter');
    const tweet = (i: number) => ({
      id: `t${i}`,
      text: `tweet ${i}`,
      created_at: new Date(Date.parse('2026-12-03T06:00:00.000Z') - i * 3600000).toISOString(),
      public_metrics: { impression_count: i === 16 ? 9000 : 10, like_count: 1, retweet_count: 0, reply_count: 0 }
    });
    await h.sync((url) => {
      if (url.includes('user.fields=public_metrics')) return { data: { id: 'acct-1', public_metrics: { followers_count: 50 } } };
      if (url.includes('/tweets?')) {
        if (url.includes('pagination_token=PAGE2')) return { data: [tweet(16)], meta: {} };
        return { data: Array.from({ length: 15 }, (_, i) => tweet(i + 1)), meta: { next_token: 'PAGE2' } };
      }
      return undefined;
    });
    const rows = await h.posts();
    expect(rows).toHaveLength(16);
    expect(rows.find((r) => r.providerPostId === 't16')?.impressions).toBe(9000);
    expect((await h.snapshot())?.postInventory?.complete).toBe(true);
    await h.app.close();
  });

  it('TikTok: the response cursor is sent back in the next request body', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a138-tt@beeloft.id', 'tiktok');
    const bodies: string[] = [];
    const video = (i: number) => ({
      id: `v${i}`,
      title: `video ${i}`,
      create_time: Math.floor((Date.parse('2026-12-03T06:00:00.000Z') - i * 3600000) / 1000),
      view_count: i === 16 ? 7000 : 5,
      like_count: 0,
      comment_count: 0,
      share_count: 0
    });
    await h.sync((url, init) => {
      if (url.includes('/v2/user/info/')) return { data: { user: { follower_count: 10, display_name: 'tt' } } };
      if (url.includes('/v2/video/list/')) {
        bodies.push(String(init?.body ?? ''));
        const body = JSON.parse(String(init?.body ?? '{}')) as { cursor?: number };
        if (body.cursor === 1700000000000) return { data: { videos: [video(16)], has_more: false, cursor: 0 } };
        return {
          data: { videos: Array.from({ length: 15 }, (_, i) => video(i + 1)), has_more: true, cursor: 1700000000000 }
        };
      }
      return undefined;
    });
    expect(bodies.map((b) => JSON.parse(b))).toEqual([{ max_count: 15 }, { max_count: 15, cursor: 1700000000000 }]);
    const rows = await h.posts();
    expect(rows).toHaveLength(16);
    expect(rows.find((r) => r.providerPostId === 'v16')?.impressions).toBe(7000);
    await h.app.close();
  });
});
