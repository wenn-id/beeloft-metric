import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncHarness } from './auditSyncHarness.js';

describe('audit #120: a keyword bid is a target, and unmeasured keyword metrics are unavailable', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function list(h: Awaited<ReturnType<typeof createSyncHarness>>) {
    const r = await h.app.inject({
      method: 'GET',
      url: `/api/v2/advertising/keywords?blogId=${h.blogId}`,
      headers: { cookie: h.cookie }
    });
    expect(r.statusCode).toBe(200);
    return r.json().data as Array<Record<string, unknown>>;
  }

  it('target CPC 1.25: stored as targetCpc, with no Avg CPC and no Quality Score 8', async () => {
    const h = await createSyncHarness('a120-create@beeloft.id', 'googleAds');
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/v2/advertising/keywords',
      headers: { cookie: h.cookie },
      payload: { blogId: h.blogId, keyword: 'content calendar software', matchType: 'PHRASE', targetCpc: 1.25 }
    });
    expect(r.statusCode).toBe(200);
    const expected = {
      keyword: 'content calendar software',
      targetCpc: 1.25,
      avgCpc: null,
      impressions: null,
      clicks: null,
      conversions: null,
      qualityScore: null,
      metricsSource: 'local'
    };
    expect(r.json().data).toMatchObject(expected);
    expect(r.json().data).not.toHaveProperty('cpc');
    expect((await list(h))[0]).toMatchObject(expected);
    await h.app.close();
  });

  it('a bid sent in the legacy `cpc` field is still a target, never an average', async () => {
    const h = await createSyncHarness('a120-legacy-body@beeloft.id', 'googleAds');
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/v2/advertising/keywords',
      headers: { cookie: h.cookie },
      payload: { blogId: h.blogId, keyword: 'social scheduler', cpc: 1.25 }
    });
    expect(r.json().data).toMatchObject({ targetCpc: 1.25, avgCpc: null, qualityScore: null });
    await h.app.close();
  });

  it('no bid entered: target is unavailable instead of an invented 0.35', async () => {
    const h = await createSyncHarness('a120-nobid@beeloft.id', 'googleAds');
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/v2/advertising/keywords',
      headers: { cookie: h.cookie },
      payload: { blogId: h.blogId, keyword: 'no bid' }
    });
    expect(r.json().data).toMatchObject({ targetCpc: null, avgCpc: null });
    await h.app.close();
  });

  it('keywords stored before the fix lose the synthetic 8/10 and keep their bid as the target', async () => {
    const h = await createSyncHarness('a120-stored@beeloft.id', 'googleAds');
    const user = (await h.repo.getUserById(h.userId))!;
    user.workspace.adKeywords.unshift({
      id: 'kw_old',
      blogId: h.blogId,
      keyword: 'old keyword',
      matchType: 'PHRASE',
      cpc: 1.25,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      qualityScore: 8
    } as never);
    await h.repo.saveUser(user);
    const row = (await list(h))[0];
    expect(row).toMatchObject({
      id: 'kw_old',
      targetCpc: 1.25,
      avgCpc: null,
      impressions: null,
      clicks: null,
      conversions: null,
      qualityScore: null,
      metricsSource: 'local'
    });
    await h.app.close();
  });
});
