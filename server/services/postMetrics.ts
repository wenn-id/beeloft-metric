import type { BeeloftDatabase, EvolutionPostRow, NetworkKey } from '../types.js';

/**
 * Post-level measurements. Every metric is nullable: null means "the provider did not measure this
 * for the post" and is rendered as a dash. A different quantity is never substituted (likes are not
 * reach, shares are not clicks, follower counts are not impressions).
 */
export interface PostMeasurement {
  /** Content deliveries as measured by the provider, in `impressionsUnit`. */
  impressions?: number | null;
  impressionsUnit?: 'impressions' | 'views' | null;
  /** Unique accounts reached, only when the provider reports it for this post. */
  reach?: number | null;
  /** Link clicks, only when the provider reports them for this post. */
  clicks?: number | null;
  /** Sum of the reactions listed in `interactionKinds`. */
  interactions?: number | null;
  interactionKinds?: string[];
  /** Account followers at observation time (denominator of a follower-based engagement rate). */
  followersAtSync?: number | null;
  /** Provider endpoint/fields the values were read from. */
  source: string;
  observedAt: string;
}

function measured(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

export function buildPostRow(
  base: Pick<EvolutionPostRow, 'id' | 'blogId' | 'network' | 'title' | 'publishedAt' | 'format'> & {
    /** Provider publication timestamp as returned; stored as an ISO instant when it parses. */
    publishedTime?: string;
  },
  m: PostMeasurement
): EvolutionPostRow {
  const impressions = measured(m.impressions);
  const { publishedTime: rawTime, ...identity } = base;
  const publishedMs = rawTime ? Date.parse(rawTime) : NaN;
  return {
    ...identity,
    ...(Number.isFinite(publishedMs) ? { publishedTime: new Date(publishedMs).toISOString() } : {}),
    impressions,
    impressionsUnit: impressions === null ? null : (m.impressionsUnit ?? 'impressions'),
    reach: measured(m.reach),
    clicks: measured(m.clicks),
    interactions: measured(m.interactions),
    interactionKinds: m.interactionKinds ?? [],
    followersAtSync: measured(m.followersAtSync),
    // Derived per request from comparable inputs (see presentPostRows); never stored pre-mixed.
    engagementRate: null,
    engagementBasis: null,
    engagementDenominator: null,
    metricsSource: m.source,
    observedAt: m.observedAt
  };
}

/** A post Beeloft just published: nothing has been measured yet. */
export function buildUnmeasuredPostRow(
  base: Pick<EvolutionPostRow, 'id' | 'blogId' | 'network' | 'title' | 'publishedAt' | 'format'>,
  observedAt: string
): EvolutionPostRow {
  return buildPostRow(base, { source: 'published_not_yet_measured', observedAt });
}

/**
 * Shapes stored rows for the Evolution response.
 * - Rows written before the audit carry no measurement source: their numbers were proxies
 *   (likes as reach, shares as clicks, follower counts as impressions) and are shown as unavailable.
 * - Engagement rate is recomputed for every row with the same definition, the brand's ratio mode:
 *   interactions / reach (REACH) or interactions / followers at sync (FOLLOWERS). When the numerator
 *   or that denominator was not measured the rate is null rather than computed on another base.
 * - Ranking uses only that comparable rate; rows without it follow, newest first.
 */
export function presentPostRows(
  rows: EvolutionPostRow[],
  mode: 'REACH' | 'FOLLOWERS' | undefined
): EvolutionPostRow[] {
  const basis: 'reach' | 'followers' = mode === 'FOLLOWERS' ? 'followers' : 'reach';
  const shaped = rows.map((row): EvolutionPostRow => {
    if (!row.metricsSource) {
      return {
        ...row,
        impressions: null,
        impressionsUnit: null,
        reach: null,
        clicks: null,
        interactions: null,
        interactionKinds: [],
        followersAtSync: null,
        engagementRate: null,
        engagementBasis: null,
        engagementDenominator: null,
        metricsSource: 'legacy_unverified'
      };
    }
    const interactions = measured(row.interactions);
    const denominator = basis === 'followers' ? measured(row.followersAtSync) : measured(row.reach);
    const rate =
      interactions !== null && denominator !== null && denominator > 0
        ? Number(((interactions / denominator) * 100).toFixed(2))
        : null;
    return {
      ...row,
      engagementRate: rate,
      engagementBasis: rate === null ? null : basis,
      engagementDenominator: rate === null ? null : denominator
    };
  });
  return shaped.sort((a, b) => {
    if (a.engagementRate !== null && b.engagementRate !== null) {
      return b.engagementRate - a.engagementRate || b.publishedAt.localeCompare(a.publishedAt);
    }
    if (a.engagementRate !== null) return -1;
    if (b.engagementRate !== null) return 1;
    return b.publishedAt.localeCompare(a.publishedAt);
  });
}

/** Stored row of a provider post, used to carry measured insights over between budgeted syncs. */
export function findStoredPost(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  id: string
): EvolutionPostRow | undefined {
  // A planner receipt and the imported post share one row, identified by the provider's post ID.
  const providerPostId = /^ext-[a-z]+-(.+)$/.exec(id)?.[1];
  return workspace.topPosts.find(
    (row) =>
      row.blogId === blogId &&
      row.network === network &&
      (row.id === id || (providerPostId !== undefined && row.providerPostId === providerPostId))
  );
}

/**
 * Picks which posts get a per-post insights request this sync: never-measured posts first, then the
 * ones measured longest ago, so a bounded budget still refreshes the whole recent list over time.
 */
export function pickInsightTargets<T extends { rowId: string }>(
  candidates: T[],
  stored: (rowId: string) => EvolutionPostRow | undefined,
  insightSource: string,
  budget: number
): Set<string> {
  const ranked = candidates
    .map((c, index) => {
      const prev = stored(c.rowId);
      const last = prev?.metricsSource === insightSource && prev.observedAt ? prev.observedAt : '';
      return { rowId: c.rowId, last, index };
    })
    .sort((a, b) => a.last.localeCompare(b.last) || a.index - b.index);
  return new Set(ranked.slice(0, budget).map((r) => r.rowId));
}
