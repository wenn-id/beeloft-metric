import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractHashtagTokens, normalizeTag } from '../services/tagTrackers.js';
import type { EvolutionPostRow, NetworkKey, PlannerPost } from '../types.js';
import { setToday } from './auditSyncHarness.js';
import { REPOS, createBrandHarness, type BrandHarness } from './audit7Batch7Harness.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const TODAY = '2026-12-10T05:00:00.000Z';

function plannerPost(blogId: number, id: string, patch: Partial<PlannerPost>): PlannerPost {
  return {
    id,
    blogId,
    scheduledAt: '2026-12-05T09:00:00.000Z',
    text: '',
    firstComment: '',
    media: [],
    networks: ['instagram'],
    status: 'DRAFT',
    notes: '',
    ...patch
  };
}

/** A planner post delivered successfully to `network` at `at`, with its inventory row. */
function published(
  blogId: number,
  id: string,
  text: string,
  network: NetworkKey,
  at: string,
  measured: { impressions: number | null; clicks: number | null } = { impressions: null, clicks: null }
): { post: PlannerPost; row: EvolutionPostRow } {
  const providerPostId = `prov-${id}-${network}`;
  return {
    post: plannerPost(blogId, id, {
      text,
      networks: [network],
      status: 'PUBLISHED',
      scheduledAt: at,
      deliveryResults: [{ network, status: 'PUBLISHED', detail: 'ok', attemptedAt: at, providerPostId }]
    }),
    row: {
      id: `tp-${id}-${network}`,
      blogId,
      network,
      title: text.slice(0, 90),
      publishedAt: at.slice(0, 10),
      publishedTime: at,
      format: 'Post',
      impressions: measured.impressions,
      reach: null,
      engagementRate: null,
      clicks: measured.clicks,
      plannerPostId: id,
      providerPostId
    }
  };
}

async function addPosts(h: BrandHarness, items: Array<{ post: PlannerPost; row?: EvolutionPostRow }>) {
  await h.mutate((ws) => {
    for (const item of items) {
      ws.plannerPosts.push(item.post);
      if (item.row) ws.topPosts.push(item.row);
    }
  });
}

async function campaigns(h: BrandHarness) {
  return (await h.get(`/api/v2/reporting/campaigns-dashboard?blogId=${h.blogId}`)).json().data as Array<Record<string, unknown>>;
}

async function hashtags(h: BrandHarness) {
  return (await h.get(`/api/v2/hashtags/historical?blogId=${h.blogId}`)).json().data as Array<Record<string, unknown>>;
}

describe('Analytics audit #35 (#148): campaign and hashtag trackers are live, exact and measured', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`a December "sale" tracker starts at 0 next to a November "wholesale" draft, then follows two December posts with 400 impressions and 8 clicks (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a148-campaign-${label.toLowerCase()}@example.com`, makeRepo());
      await addPosts(h, [
        { post: plannerPost(h.blogId, 'draft-nov', { text: 'Our wholesale price list is out', scheduledAt: '2026-11-12T09:00:00.000Z' }) }
      ]);

      const created = await h.post('/api/v2/reporting/campaigns-dashboard', {
        blogId: h.blogId,
        name: 'December sale',
        tag: 'sale',
        startDate: '2026-12-01',
        endDate: '2026-12-31'
      });
      expect(created.statusCode).toBe(200);
      // Was 1: the unpublished November draft containing "wholesale" matched by substring.
      expect(created.json().data).toMatchObject({ postsCount: 0, impressions: null, clicks: null });

      await addPosts(h, [
        published(h.blogId, 'dec-1', 'Doors open! #sale', 'instagram', '2026-12-03T10:00:00.000Z', { impressions: 250, clicks: 5 }),
        published(h.blogId, 'dec-2', 'Last days of the #Sale #gift', 'facebook', '2026-12-08T10:00:00.000Z', { impressions: 150, clicks: 3 })
      ]);

      // Was frozen at the creation-time count with 0 impressions and 0 clicks.
      const [tracker] = await campaigns(h);
      expect(tracker).toMatchObject({
        tag: 'sale',
        postsCount: 2,
        impressions: 400,
        clicks: 8,
        publications: 2,
        impressionsMeasuredPublications: 2,
        clicksMeasuredPublications: 2
      });
    });

    it(`only exact tokens, successful publications and the tracker's own dates count (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a148-rules-${label.toLowerCase()}@example.com`, makeRepo());
      await h.post('/api/v2/reporting/campaigns-dashboard', {
        blogId: h.blogId,
        name: 'December sale',
        tag: '#Sale',
        startDate: '2026-12-01',
        endDate: '2026-12-31'
      });
      await addPosts(h, [
        published(h.blogId, 'ok', 'Now on #sale', 'instagram', '2026-12-03T10:00:00.000Z', { impressions: 100, clicks: null }),
        // Other tokens that merely contain the tag.
        published(h.blogId, 'sales', 'Meet our #sales team', 'instagram', '2026-12-03T11:00:00.000Z', { impressions: 9000, clicks: 90 }),
        published(h.blogId, 'word', 'A sale without a hashtag, wholesale only', 'instagram', '2026-12-03T12:00:00.000Z', { impressions: 9000, clicks: 90 }),
        // Right tag, published outside the tracker's dates.
        published(h.blogId, 'nov', 'Early #sale', 'instagram', '2026-11-28T10:00:00.000Z', { impressions: 9000, clicks: 90 }),
        // Right tag, never published successfully.
        { post: plannerPost(h.blogId, 'draft', { text: 'Draft #sale', scheduledAt: '2026-12-04T09:00:00.000Z' }) },
        { post: plannerPost(h.blogId, 'scheduled', { text: 'Soon #sale', status: 'SCHEDULED', scheduledAt: '2026-12-20T09:00:00.000Z' }) },
        {
          post: plannerPost(h.blogId, 'failed', {
            text: 'Oops #sale',
            status: 'FAILED',
            scheduledAt: '2026-12-04T09:00:00.000Z',
            deliveryResults: [{ network: 'instagram', status: 'FAILED', detail: 'rejected', attemptedAt: '2026-12-04T09:00:00.000Z' }]
          })
        }
      ]);

      const [tracker] = await campaigns(h);
      expect(tracker).toMatchObject({ postsCount: 1, impressions: 100, publications: 1 });
      // Clicks were not measured for the one matching publication: unavailable, not zero.
      expect(tracker.clicks).toBeNull();
      expect(tracker.clicksMeasuredPublications).toBe(0);
    });

    it(`an X draft with #sales is not counted on the Instagram #sale tracker; the tracker follows its own network (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a148-hashtag-${label.toLowerCase()}@example.com`, makeRepo());
      await addPosts(h, [
        { post: plannerPost(h.blogId, 'x-draft', { text: 'Join our #sales webinar', networks: ['twitter'] }) }
      ]);

      const created = await h.post('/api/v2/hashtags/historical', { blogId: h.blogId, hashtag: '#sale', network: 'instagram' });
      expect(created.statusCode).toBe(200);
      // Was 1: any planner post of any network containing the substring "#sale".
      expect(created.json().data).toMatchObject({ hashtag: '#sale', network: 'instagram', postsCount: 0, impressions: null });

      await addPosts(h, [
        published(h.blogId, 'ig-1', 'Weekend #SALE', 'instagram', '2026-12-06T10:00:00.000Z', { impressions: 400, clicks: 8 }),
        published(h.blogId, 'ig-2', 'More #sale', 'instagram', '2026-12-07T10:00:00.000Z'),
        // Same hashtag, published on another network.
        published(h.blogId, 'x-1', 'Also here #sale', 'twitter', '2026-12-06T10:00:00.000Z', { impressions: 7000, clicks: 70 })
      ]);
      await h.post('/api/v2/hashtags/historical', { blogId: h.blogId, hashtag: 'sale', network: 'twitter' });

      const rows = await hashtags(h);
      const ig = rows.find((r) => r.network === 'instagram')!;
      const x = rows.find((r) => r.network === 'twitter')!;
      // Two Instagram publications, one of them measured: 400 is a partial but real total.
      expect(ig).toMatchObject({ postsCount: 2, impressions: 400, publications: 2, impressionsMeasuredPublications: 1 });
      expect(x).toMatchObject({ postsCount: 1, impressions: 7000 });
      expect(typeof ig.computedAt).toBe('string');
    });

    it(`several trackers are answered from one index, each with its own tag and dates (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a148-multi-${label.toLowerCase()}@example.com`, makeRepo());
      await addPosts(h, [
        published(h.blogId, 'a', '#sale #gift', 'instagram', '2026-12-02T10:00:00.000Z', { impressions: 10, clicks: 1 }),
        published(h.blogId, 'b', '#gift', 'instagram', '2026-12-09T10:00:00.000Z', { impressions: 20, clicks: 2 }),
        published(h.blogId, 'c', '#sale', 'instagram', '2026-11-30T23:30:00.000Z', { impressions: 40, clicks: 4 })
      ]);
      for (const [name, tag, startDate, endDate] of [
        ['Sale Dec', 'sale', '2026-12-01', '2026-12-31'],
        ['Gift Dec', 'gift', '2026-12-01', '2026-12-31'],
        ['Sale Nov', 'sale', '2026-11-01', '2026-11-30']
      ]) {
        await h.post('/api/v2/reporting/campaigns-dashboard', { blogId: h.blogId, name, tag, startDate, endDate });
      }
      const byName = Object.fromEntries((await campaigns(h)).map((c) => [c.name, [c.postsCount, c.impressions, c.clicks]]));
      expect(byName).toEqual({
        'Sale Dec': [1, 10, 1],
        'Gift Dec': [2, 30, 3],
        'Sale Nov': [1, 40, 4]
      });

      // Reversed or impossible tracker dates are refused.
      const bad = await h.post('/api/v2/reporting/campaigns-dashboard', {
        blogId: h.blogId,
        name: 'Bad',
        tag: 'sale',
        startDate: '2026-12-31',
        endDate: '2026-12-01'
      });
      expect(bad.statusCode).toBe(400);
    });
  }

  it('tags are normalised and matched as whole hashtag tokens', () => {
    expect(normalizeTag(' #Sale ')).toBe('sale');
    expect([...extractHashtagTokens('Big #Sale! #sales_2026, wholesale #SALE.')]).toEqual(['sale', 'sales_2026']);
    expect(extractHashtagTokens('wholesale sale').size).toBe(0);
  });
});
