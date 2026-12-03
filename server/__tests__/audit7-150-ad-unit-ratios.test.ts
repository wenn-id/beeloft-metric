import { describe, expect, it } from 'vitest';
import { adGroupForRead, campaignUnitRatios, ratioOrNull } from '../services/adRatios.js';
import type { AdCampaign, AdGroup } from '../types.js';
import { createBrandHarness, REPOS } from './audit7Batch7Harness.js';

function campaign(blogId: number, patch: Partial<AdCampaign> & { id: string }): AdCampaign {
  return {
    blogId,
    platform: 'metaAds',
    name: patch.id,
    objective: 'Sales',
    status: 'ACTIVE',
    dailyBudget: 10,
    spend: 0,
    impressions: 0,
    clicks: 0,
    conversions: null,
    revenue: null,
    source: 'local',
    ...patch
  };
}

function group(blogId: number, patch: Partial<AdGroup> & { id: string; campaignId: string }): AdGroup {
  return {
    blogId,
    campaignName: 'Parent',
    platform: 'metaAds',
    name: patch.id,
    bidStrategy: 'Lowest Cost Cap',
    dailyBudget: 20,
    spend: 0,
    clicks: 0,
    cpa: 0,
    status: 'ACTIVE',
    ...patch
  };
}

describe('Analytics audit #37 (#150): undefined unit costs and returns are unavailable, not zero', () => {
  it('a ratio needs a measured denominator above zero; a measured zero numerator is still a result', () => {
    expect(ratioOrNull(100, 0)).toBeNull();
    expect(ratioOrNull(100, null)).toBeNull();
    expect(ratioOrNull(100, undefined)).toBeNull();
    expect(ratioOrNull(null, 5)).toBeNull();
    expect(ratioOrNull(Number.NaN, 5)).toBeNull();
    expect(ratioOrNull(100, 4)).toBe(25);
    // Distinct from unavailable: three acquisitions that cost nothing.
    expect(ratioOrNull(0, 3)).toBe(0);
  });

  it('campaign rows: spend 100 / 0 clicks has no CPC, zero spend has no ROAS, zero conversions no CPA', () => {
    expect(campaignUnitRatios({ spend: 100, clicks: 0, conversions: 0, revenue: 300 })).toEqual({
      cpc: null,
      cpa: null,
      roas: 3
    });
    // The row used to print "0.00x".
    expect(campaignUnitRatios({ spend: 0, clicks: 0, conversions: 0, revenue: 0 }).roas).toBeNull();
    // Revenue not reported is not a return of 0.
    expect(campaignUnitRatios({ spend: 100, clicks: 5, conversions: null, revenue: null })).toEqual({
      cpc: 20,
      cpa: null,
      roas: null
    });
    // A measured zero return stays 0.
    expect(campaignUnitRatios({ spend: 100, clicks: 5, conversions: 2, revenue: 0 })).toEqual({
      cpc: 20,
      cpa: 50,
      roas: 0
    });
  });

  it('groups: a stored literal cpa of 0 is not a measurement; currency comes from the parent campaign', () => {
    const parent = campaign(7, { id: 'cmp-idr', currency: 'idr' });
    const fresh = adGroupForRead(group(7, { id: 'ag-new', campaignId: 'cmp-idr' }), [parent]);
    expect(fresh.cpa).toBeNull();
    expect(fresh.currency).toBe('IDR');

    // Measured zero-cost acquisitions are a real 0.
    const free = adGroupForRead(group(7, { id: 'ag-free', campaignId: 'cmp-idr', spend: 0, conversions: 3 }), [parent]);
    expect(free.cpa).toBe(0);
    const paid = adGroupForRead(group(7, { id: 'ag-paid', campaignId: 'cmp-idr', spend: 90, conversions: 3 }), [parent]);
    expect(paid.cpa).toBe(30);

    // Parent not found, parent of another brand, or parent without currency: unknown, never the brand's.
    expect(adGroupForRead(group(7, { id: 'ag-orphan', campaignId: 'cmp-1' }), [parent]).currency).toBeNull();
    expect(
      adGroupForRead(group(7, { id: 'ag-other', campaignId: 'cmp-idr' }), [campaign(8, { id: 'cmp-idr', currency: 'IDR' })])
        .currency
    ).toBeNull();
    expect(
      adGroupForRead(group(7, { id: 'ag-nocur', campaignId: 'cmp-x' }), [campaign(7, { id: 'cmp-x' })]).currency
    ).toBeNull();
  });

  for (const [label, makeRepo] of REPOS) {
    it(`API: campaign rows carry null ratios instead of zeros (${label})`, async () => {
      const h = await createBrandHarness(`a150-rows-${label.toLowerCase()}@example.com`, makeRepo());
      await h.mutate((ws, brand) => {
        brand.currency = 'USD';
        ws.adCampaigns.push(
          campaign(h.blogId, { id: 'cmp-noclicks', currency: 'USD', spend: 100, clicks: 0, conversions: 0, revenue: 300 }),
          campaign(h.blogId, { id: 'cmp-nospend', currency: 'USD', spend: 0, clicks: 0, conversions: 0, revenue: 0 }),
          campaign(h.blogId, { id: 'cmp-ok', currency: 'USD', spend: 50, clicks: 10, conversions: 5, revenue: 150 })
        );
      });
      const res = await h.get(`/api/v2/advertising/campaigns?blogId=${h.blogId}`);
      expect(res.statusCode).toBe(200);
      const rows = Object.fromEntries(
        (res.json().data.campaigns as Array<Record<string, unknown>>).map((c) => [c.id, c])
      );
      expect(rows['cmp-noclicks']).toMatchObject({ cpc: null, cpa: null, roas: 3 });
      expect(rows['cmp-nospend']).toMatchObject({ cpc: null, cpa: null, roas: null });
      expect(rows['cmp-ok']).toMatchObject({ cpc: 5, cpa: 10, roas: 3 });
    });

    it(`API: average CPC is null for spend 100 with zero clicks, and a number once clicks exist (${label})`, async () => {
      const h = await createBrandHarness(`a150-cpc-${label.toLowerCase()}@example.com`, makeRepo());
      await h.mutate((ws) => {
        ws.adCampaigns.push(campaign(h.blogId, { id: 'cmp-a', currency: 'USD', spend: 100, clicks: 0 }));
      });
      let totals = (await h.get(`/api/v2/advertising/campaigns?blogId=${h.blogId}`)).json().data.totals;
      expect(totals.avgCpc).toBeNull();
      expect(totals.avgCpcNote).toBe('No clicks were recorded for this spend.');
      expect(totals.spendByCurrency).toMatchObject([{ currency: 'USD', spend: 100, clicks: 0, cpc: null }]);

      await h.mutate((ws) => {
        ws.adCampaigns.find((c) => c.id === 'cmp-a')!.clicks = 40;
        // A local plan without spend: its clicks are not bought by the USD spend above.
        ws.adCampaigns.push(campaign(h.blogId, { id: 'cmp-plan', currency: 'USD', spend: 0, clicks: 0 }));
      });
      totals = (await h.get(`/api/v2/advertising/campaigns?blogId=${h.blogId}`)).json().data.totals;
      expect(totals.avgCpc).toBe(2.5);
      expect(totals.avgCpcCurrency).toBe('USD');
      expect(totals.avgCpcNote).toBeNull();
    });

    it(`API: average CPC is not one number across currencies; each currency keeps its own (${label})`, async () => {
      const h = await createBrandHarness(`a150-mixed-${label.toLowerCase()}@example.com`, makeRepo());
      await h.mutate((ws) => {
        ws.adCampaigns.push(
          campaign(h.blogId, { id: 'cmp-usd', currency: 'USD', spend: 100, clicks: 50 }),
          campaign(h.blogId, { id: 'cmp-idr', currency: 'IDR', spend: 1500000, clicks: 0 })
        );
      });
      const totals = (await h.get(`/api/v2/advertising/campaigns?blogId=${h.blogId}`)).json().data.totals;
      expect(totals.avgCpc).toBeNull();
      expect(totals.avgCpcNote).toMatch(/different currencies/);
      const byCurrency = Object.fromEntries(
        (totals.spendByCurrency as Array<{ currency: string; cpc: number | null }>).map((r) => [r.currency, r.cpc])
      );
      expect(byCurrency).toEqual({ USD: 2, IDR: null });
    });

    it(`API: a new group has no CPA and uses its parent campaign's currency, not the brand's (${label})`, async () => {
      const h = await createBrandHarness(`a150-group-${label.toLowerCase()}@example.com`, makeRepo());
      await h.mutate((ws, brand) => {
        brand.currency = 'USD';
        ws.adGroups = ws.adGroups.filter((g) => g.blogId !== h.blogId);
        ws.adCampaigns.push(campaign(h.blogId, { id: 'cmp-idr', name: 'Promo ID', currency: 'IDR' }));
        // A group stored before this change: literal cpa 0, no acquisitions behind it.
        ws.adGroups.push(group(h.blogId, { id: 'ag-old', campaignId: 'cmp-idr', cpa: 0 }));
        ws.adGroups.push(group(h.blogId, { id: 'ag-orphan', campaignId: 'cmp-1', cpa: 0 }));
      });

      const created = await h.post('/api/v2/advertising/adgroups', { blogId: h.blogId, name: 'New group', dailyBudget: 25 });
      expect(created.statusCode).toBe(200);
      expect(created.json().data).toMatchObject({ campaignId: 'cmp-idr', cpa: null, currency: 'IDR' });

      const list = (await h.get(`/api/v2/advertising/adgroups?blogId=${h.blogId}`)).json().data as Array<
        Record<string, unknown>
      >;
      const rows = Object.fromEntries(list.map((g) => [g.name === 'New group' ? 'ag-new' : g.id, g]));
      expect(rows['ag-new']).toMatchObject({ cpa: null, currency: 'IDR' });
      expect(rows['ag-old']).toMatchObject({ cpa: null, currency: 'IDR' });
      expect(rows['ag-orphan']).toMatchObject({ cpa: null, currency: null });
    });
  }
});
