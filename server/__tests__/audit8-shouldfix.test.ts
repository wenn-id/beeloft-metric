import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPostRow } from '../services/postMetrics.js';
import { upsertTopPosts } from '../services/socialTransport.js';
import { mergeSyncedBrandState } from '../services/sync/brandStateMerge.js';
import { getProviderManageUrl, isImportedAdCampaign } from '../services/sync/remoteAdCampaigns.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const TODAY = '2026-12-05T10:00:00.000Z';

describe('Audit #8 Should-Fix (#7-#11): single deep-dive fetch, Stories excluded from Explore Insights, error feedback, sync modularization', () => {
  it('#8: Explore Insights excludes 24h Stories from median, format winners, and outliers while preserving Stories in contentGroups', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('audit8-stories-insights@beeloft.id', 'instagram');
    const owner = (await h.repo.getUserById(h.userId))!;
    const brand = owner.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;
    brand.connections.instagram.accountId = 'acct-1';

    const rows = [
      buildPostRow(
        { id: 'ext-ig-p1', blogId: h.blogId, network: 'instagram', title: 'Feed Post 1', publishedAt: '2026-12-01', publishedTime: '2026-12-01T10:00:00Z', accountId: 'acct-1', format: 'IMAGE' },
        { source: 'meta_insights', reach: 1000, impressions: 1400, impressionsUnit: 'views', interactions: 60, contentKind: 'post', observedAt: TODAY }
      ),
      buildPostRow(
        { id: 'ext-ig-r1', blogId: h.blogId, network: 'instagram', title: 'Reel 1', publishedAt: '2026-12-02', publishedTime: '2026-12-02T14:00:00Z', accountId: 'acct-1', format: 'REEL' },
        { source: 'meta_insights', reach: 4000, impressions: 5500, impressionsUnit: 'views', interactions: 300, contentKind: 'reel', observedAt: TODAY }
      ),
      buildPostRow(
        { id: 'ext-ig-s1', blogId: h.blogId, network: 'instagram', title: '24h Story Low', publishedAt: '2026-12-04', publishedTime: '2026-12-04T09:00:00Z', accountId: 'acct-1', format: 'STORY' },
        { source: 'meta_insights', reach: 5, impressions: 6, impressionsUnit: 'views', interactions: 0, contentKind: 'story', observedAt: TODAY }
      ),
      buildPostRow(
        { id: 'ext-ig-s2', blogId: h.blogId, network: 'instagram', title: '24h Story Spike', publishedAt: '2026-12-04', publishedTime: '2026-12-04T10:00:00Z', accountId: 'acct-1', format: 'STORY' },
        { source: 'meta_insights', reach: 50000, impressions: 60000, impressionsUnit: 'views', interactions: 10, contentKind: 'story', observedAt: TODAY }
      )
    ];
    upsertTopPosts(owner.workspace, rows);
    await h.repo.upsertPostInventory(h.userId, rows);
    await h.repo.saveUser(owner);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=instagram&days=30`,
      headers: { cookie: h.cookie }
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;

    // Stories remain intact in Content > Stories tab.
    expect(data.contentGroups.stories.items.map((p: { id: string }) => p.id).sort()).toEqual(['ext-ig-s1', 'ext-ig-s2']);

    // Explore Insights excludes Stories from format winners, median, and outliers.
    const formats = data.exploreInsights.formatWinners.map((f: { format: string }) => f.format.toLowerCase());
    expect(formats).not.toContain('story');
    const outlierIds = [
      ...data.exploreInsights.outliers.top.map((o: { id: string }) => o.id),
      ...data.exploreInsights.outliers.underperforming.map((o: { id: string }) => o.id)
    ];
    expect(outlierIds).not.toContain('ext-ig-s1');
    expect(outlierIds).not.toContain('ext-ig-s2');
    // Median of Feed (1000) and Reel (4000) is 2500 (unaffected by Story reach 5 or 50000).
    expect(data.exploreInsights.medianScore).toBe(2500);
    await h.app.close();
  });

  it('#7 & #9: EvolutionView skips redundant /summary on deep-dive success and surfaces errors on CSV/competitor/hashtag actions', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/views/app/EvolutionView.vue'), 'utf8');
    const loadFn = src.slice(src.indexOf('async function loadSummary'), src.indexOf('async function connectWebNow'));
    expect(loadFn).toContain('if (deepLoaded)');
    expect(loadFn).toContain('return;');

    const exportFn = src.slice(src.indexOf('async function exportCsv'), src.indexOf('let rtTimer'));
    expect(exportFn).toContain('errorMsg.value = msg');
    expect(exportFn).toContain('catch (err)');

    const compFn = src.slice(src.indexOf('async function addCompetitor'), src.indexOf('function openQuickConnect'));
    expect(compFn).toContain('Unable to track competitor.');
    expect(compFn).toContain('Unable to remove competitor.');
    expect(compFn).toContain('Unable to track hashtag.');
  });

  it('#11: extracted sync submodules expose brand state merge and remote ad campaign helpers', () => {
    expect(typeof mergeSyncedBrandState).toBe('function');
    expect(isImportedAdCampaign({ id: 'meta-123' })).toBe(true);
    expect(isImportedAdCampaign({ id: 'local-1', source: 'local' })).toBe(false);
    expect(getProviderManageUrl('metaAds')).toContain('adsmanager.facebook.com');
  });
});
