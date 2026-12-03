import type { AdCampaign, AdGroup } from '../types.js';

/**
 * Unit costs and returns of advertising rows. A ratio exists only when its denominator was
 * measured and is greater than zero; otherwise it is null ("unavailable"), never 0. A real zero is
 * still a result: spend 0 over 3 conversions is a cost per acquisition of 0, and revenue 0 over a
 * spend of 100 is a return of 0.
 */
export function ratioOrNull(
  numerator: number | null | undefined,
  denominator: number | null | undefined
): number | null {
  if (typeof numerator !== 'number' || !Number.isFinite(numerator)) return null;
  if (typeof denominator !== 'number' || !Number.isFinite(denominator) || denominator <= 0) return null;
  return numerator / denominator;
}

export interface AdUnitRatios {
  /** Spend per click; null when no click was recorded. */
  cpc: number | null;
  /** Spend per conversion; null when conversions were not reported or are zero. */
  cpa: number | null;
  /** Revenue per unit of spend; null when no purchase value was reported or nothing was spent. */
  roas: number | null;
}

/**
 * Ratios of one campaign row. Spend, clicks, conversions and revenue of a row come from the same
 * import, so they share one currency and one date window.
 */
export function campaignUnitRatios(
  c: Pick<AdCampaign, 'spend' | 'clicks' | 'conversions' | 'revenue'>
): AdUnitRatios {
  return {
    cpc: ratioOrNull(c.spend, c.clicks),
    cpa: ratioOrNull(c.spend, c.conversions),
    roas: c.revenue === null || c.revenue === undefined ? null : ratioOrNull(c.revenue, c.spend)
  };
}

/** Upper-cased ISO code, or null when the row carries no currency. */
export function normalizeCurrencyCode(raw: string | null | undefined): string | null {
  const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return code || null;
}

export type AdGroupView = Omit<AdGroup, 'cpa'> & {
  /** Spend per acquisition; null until acquisitions were measured for this group. */
  cpa: number | null;
  /** Currency of the group's amounts: its parent campaign's. null = parent or currency unknown. */
  currency: string | null;
};

/**
 * An ad group as the API returns it. Its amounts are in the currency of its parent campaign (looked
 * up among the brand's campaigns already in memory), never assumed to be the brand's. A stored
 * `cpa` is ignored: it was written as a literal 0 at creation and no acquisition count exists
 * behind it, so cost per acquisition is derived from spend and measured conversions only.
 */
export function adGroupForRead(
  group: AdGroup,
  campaigns: ReadonlyArray<Pick<AdCampaign, 'id' | 'blogId' | 'currency'>>
): AdGroupView {
  const parent = campaigns.find((c) => c.id === group.campaignId && c.blogId === group.blogId);
  return {
    ...group,
    cpa: ratioOrNull(group.spend, group.conversions),
    currency: normalizeCurrencyCode(parent?.currency)
  };
}
