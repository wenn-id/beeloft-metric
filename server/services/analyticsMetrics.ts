import type {
  BeeloftDatabase,
  Brand,
  DailyMetricPoint,
  NetworkKey,
  PlatformRepository
} from '../types.js';
import { analyticsImportReason, importsMetric, unavailableFields, type CoverageField } from './metricCoverage.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDateString(val: unknown): val is string {
  return typeof val === 'string' && ISO_DATE_RE.test(val.trim());
}

export function computeRollingDateWindow(
  days: number,
  nowMs = Date.now()
): {
  dateFrom: string;
  dateTo: string;
  prevDateFrom: string;
  prevDateTo: string;
} {
  const safeDays = Math.max(1, Math.min(365, Math.floor(days)));
  const dateTo = new Date(nowMs).toISOString().slice(0, 10);
  const dateFrom = new Date(nowMs - (safeDays - 1) * 86400000).toISOString().slice(0, 10);
  const prevDateTo = new Date(nowMs - safeDays * 86400000).toISOString().slice(0, 10);
  const prevDateFrom = new Date(nowMs - (safeDays * 2 - 1) * 86400000).toISOString().slice(0, 10);
  return { dateFrom, dateTo, prevDateFrom, prevDateTo };
}

function enumerateDatesInclusive(dateFrom: string, dateTo: string): string[] {
  const startMs = Date.parse(`${dateFrom}T00:00:00.000Z`);
  const endMs = Date.parse(`${dateTo}T00:00:00.000Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return [];
  }
  const out: string[] = [];
  const maxDays = 366;
  for (let ms = startMs, count = 0; ms <= endMs && count < maxDays; ms += 86400000, count += 1) {
    out.push(new Date(ms).toISOString().slice(0, 10));
  }
  return out;
}

export async function buildLiveWebDailySeries(params: {
  repo: PlatformRepository;
  workspace: BeeloftDatabase;
  blogId: number;
  dateFrom: string;
  dateTo: string;
}): Promise<DailyMetricPoint[]> {
  const { repo, workspace, blogId, dateFrom, dateTo } = params;
  const stored = (workspace.metricsSeries[String(blogId)]?.web ?? []).filter(
    (pt) => pt.date >= dateFrom && pt.date <= dateTo
  );
  const byDate = new Map<string, DailyMetricPoint>();
  for (const pt of stored) {
    byDate.set(pt.date, { ...pt });
  }

  const liveDays = await repo.aggregateWebDailyMetrics(
    blogId,
    `${dateFrom}T00:00:00.000Z`,
    `${dateTo}T23:59:59.999Z`
  );

  for (const live of liveDays) {
    if (live.date < dateFrom || live.date > dateTo) continue;
    const existing = byDate.get(live.date) ?? {
      date: live.date,
      impressions: 0,
      reach: 0,
      followers: 0,
      interactions: 0,
      clicks: 0
    };
    existing.impressions = Math.max(existing.impressions, live.impressions);
    existing.reach = Math.max(existing.reach, live.reach);
    existing.followers = Math.max(existing.followers, live.followers);
    existing.interactions = Math.max(existing.interactions, live.interactions);
    existing.clicks = Math.max(existing.clicks, live.clicks);
    byDate.set(live.date, existing);
  }

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export function countPublishedPostsInRange(
  workspace: BeeloftDatabase,
  blogId: number,
  dateFrom: string,
  dateTo: string
): number {
  let postsCount = 0;
  for (const p of workspace.plannerPosts) {
    if (p.blogId !== blogId) continue;
    const receipts = Array.isArray(p.deliveryResults) ? p.deliveryResults : [];
    if (receipts.length > 0) {
      const hasDeliveredInRange = receipts.some((r) => {
        if (r.status !== 'PUBLISHED') return false;
        const deliveredDay = (r.attemptedAt || '').slice(0, 10);
        return deliveredDay >= dateFrom && deliveredDay <= dateTo;
      });
      if (hasDeliveredInRange) postsCount += 1;
      continue;
    }
    if (p.status !== 'PUBLISHED') continue;
    const fallbackDay = (p.scheduledAt || '').slice(0, 10);
    if (fallbackDay >= dateFrom && fallbackDay <= dateTo) {
      postsCount += 1;
    }
  }
  return postsCount;
}

export function countPublishedDeliveriesInRange(
  workspace: BeeloftDatabase,
  blogId: number,
  dateFrom: string,
  dateTo: string
): number {
  let deliveriesCount = 0;
  for (const p of workspace.plannerPosts) {
    if (p.blogId !== blogId) continue;
    const receipts = Array.isArray(p.deliveryResults) ? p.deliveryResults : [];
    if (receipts.length > 0) {
      for (const r of receipts) {
        if (r.status !== 'PUBLISHED') continue;
        const deliveredDay = (r.attemptedAt || '').slice(0, 10);
        if (deliveredDay >= dateFrom && deliveredDay <= dateTo) {
          deliveriesCount += 1;
        }
      }
      continue;
    }
    if (p.status !== 'PUBLISHED') continue;
    const fallbackDay = (p.scheduledAt || '').slice(0, 10);
    if (fallbackDay >= dateFrom && fallbackDay <= dateTo) {
      deliveriesCount += Math.max(1, p.networks.length);
    }
  }
  return deliveriesCount;
}

export function withoutInvalidFields(pt: DailyMetricPoint): DailyMetricPoint {
  if (!pt.invalid || pt.invalid.length === 0) return pt;
  const clean: DailyMetricPoint = {
    date: pt.date,
    impressions: pt.impressions,
    reach: pt.reach,
    followers: pt.followers,
    interactions: pt.interactions,
    clicks: pt.clicks
  };
  if (pt.followersObserved !== undefined) clean.followersObserved = pt.followersObserved;
  for (const field of pt.invalid) {
    clean[field] = 0;
  }
  return clean;
}

/**
 * Whether a row carries a profile count that was observed on its own date. Rows written before the
 * flag existed count as observed only when positive: their zero is indistinguishable from the
 * "unknown" a pre-audit sync stored as 0.
 */
export function hasObservedFollowers(pt: DailyMetricPoint): boolean {
  if (pt.followersObserved === true) return true;
  if (pt.followersObserved === false) return false;
  return pt.followers > 0;
}

export interface CanonicalBrandMetrics {
  connected: boolean;
  connectedNetworks: NetworkKey[];
  hasLiveWeb: boolean;
  dateFrom: string;
  dateTo: string;
  series: DailyMetricPoint[];
  impressions: number;
  reach: number;
  interactions: number;
  clicks: number;
  latestFollowers: number;
  followersDelta: number;
  /** At least one selected channel has an observed audience count in the window. */
  followersObserved: boolean;
  /**
   * At least one selected channel has two observed counts on different dates in the window.
   * Without it `followersDelta` is 0 because no comparable baseline exists, not because nothing changed.
   */
  followersDeltaAvailable: boolean;
  hasSocialChannels: boolean;
  socialReach: number;
  socialInteractions: number;
  socialFollowers: number;
  socialMissingReachForInteractions: boolean;
  postsPublished: number;
  deliveriesPublished: number;
  /**
   * Selected channels whose connection imports no (or only part of a) daily analytics series.
   * The listed metrics of those channels are excluded from every total above.
   */
  unavailable: Array<{ network: NetworkKey; metrics: CoverageField[]; reason: string }>;
}

export async function computeCanonicalBrandMetrics(params: {
  repo: PlatformRepository;
  workspace: BeeloftDatabase;
  brand: Brand;
  network?: string;
  dateFrom: string;
  dateTo: string;
  fillMissingDates?: boolean;
}): Promise<CanonicalBrandMetrics> {
  const { repo, workspace, brand, dateFrom, dateTo } = params;
  const network = (params.network || 'brandSummary').trim();
  const fillMissingDates = params.fillMissingDates === true;

  const hasLiveWeb =
    Boolean(brand.connections.web?.connected) || (await repo.hasBrandWebEvents(brand.blogId));
  const connectedConns = Object.values(brand.connections).filter(
    (c) => c.connected || (c.network === 'web' && hasLiveWeb)
  );
  const connectedNetworks = connectedConns.map((c) => c.network);
  const postsPublished = countPublishedPostsInRange(workspace, brand.blogId, dateFrom, dateTo);
  const deliveriesPublished = countPublishedDeliveriesInRange(
    workspace,
    brand.blogId,
    dateFrom,
    dateTo
  );

  let selectedNetworks: NetworkKey[];
  if (network === 'brandSummary') {
    if (connectedNetworks.length === 0) {
      return {
        connected: false,
        connectedNetworks,
        hasLiveWeb,
        dateFrom,
        dateTo,
        series: [],
        impressions: 0,
        reach: 0,
        interactions: 0,
        clicks: 0,
        latestFollowers: 0,
        followersDelta: 0,
        followersObserved: false,
        followersDeltaAvailable: false,
        hasSocialChannels: false,
        socialReach: 0,
        socialInteractions: 0,
        socialFollowers: 0,
        socialMissingReachForInteractions: false,
        postsPublished,
        deliveriesPublished,
        unavailable: []
      };
    }
    selectedNetworks = connectedNetworks;
  } else {
    const targetConn = brand.connections[network as NetworkKey];
    const targetConnected = Boolean(targetConn?.connected || (network === 'web' && hasLiveWeb));
    if (!targetConn || !targetConnected) {
      return {
        connected: false,
        connectedNetworks,
        hasLiveWeb,
        dateFrom,
        dateTo,
        series: [],
        impressions: 0,
        reach: 0,
        interactions: 0,
        clicks: 0,
        latestFollowers: 0,
        followersDelta: 0,
        followersObserved: false,
        followersDeltaAvailable: false,
        hasSocialChannels: false,
        socialReach: 0,
        socialInteractions: 0,
        socialFollowers: 0,
        socialMissingReachForInteractions: false,
        postsPublished,
        deliveriesPublished,
        unavailable: []
      };
    }
    selectedNetworks = [network as NetworkKey];
  }

  const brandSeriesMap = workspace.metricsSeries[String(brand.blogId)] ?? {};
  const needsWeb = selectedNetworks.includes('web');
  const liveWebSeries = needsWeb
    ? await buildLiveWebDailySeries({
        repo,
        workspace,
        blogId: brand.blogId,
        dateFrom,
        dateTo
      })
    : [];

  const byDate = new Map<string, DailyMetricPoint>();
  if (fillMissingDates) {
    for (const d of enumerateDatesInclusive(dateFrom, dateTo)) {
      byDate.set(d, { date: d, impressions: 0, reach: 0, followers: 0, interactions: 0, clicks: 0 });
    }
  }

  let latestFollowers = 0;
  let followersDelta = 0;
  let followersObserved = false;
  let followersDeltaAvailable = false;
  let hasSocialChannels = false;
  let socialReach = 0;
  let socialInteractions = 0;
  let socialFollowers = 0;
  let socialMissingReachForInteractions = false;
  const unavailable: CanonicalBrandMetrics['unavailable'] = [];

  for (const net of selectedNetworks) {
    const missing = unavailableFields(net);
    if (missing.length > 0) {
      unavailable.push({ network: net, metrics: missing, reason: analyticsImportReason(net) ?? '' });
    }
    const rawPts = net === 'web' ? liveWebSeries : (brandSeriesMap[net] ?? []);
    const inWindow = rawPts
      .filter((pt) => pt.date >= dateFrom && pt.date <= dateTo)
      .sort((a, b) => a.date.localeCompare(b.date));

    // Deduplicate same-date snapshots within one channel by keeping the latest entry.
    // Values flagged invalid (pre-audit lifetime/rolling/estimated totals stamped on a date)
    // are not measurements of that day and never enter a sum.
    const perChannelByDate = new Map<string, DailyMetricPoint>();
    for (const pt of inWindow) {
      const clean = withoutInvalidFields(pt);
      if (missing.length === 0) {
        perChannelByDate.set(pt.date, clean);
        continue;
      }
      // Metrics this connection does not import are not measurements, whatever a row may hold
      // (zero-filled days, or an identity-time follower count seeded on an ad channel).
      const masked: DailyMetricPoint = { ...clean };
      for (const field of missing) {
        if (field === 'followers') {
          masked.followers = 0;
          masked.followersObserved = false;
        } else {
          masked[field] = 0;
        }
      }
      perChannelByDate.set(pt.date, masked);
    }
    const cleanChannelPts = Array.from(perChannelByDate.values()).sort((a, b) =>
      a.date.localeCompare(b.date)
    );

    // Audience size and net change use only rows whose count was observed on that date. A row that
    // merely carries other metrics (or an unknown count stored as 0) is neither the latest audience
    // nor a growth baseline, so a failed or first-ever profile read cannot appear as a loss or gain.
    // Web rows are first-party daily visitor counts and are always measurements of their day.
    let chanLatestFollowers = 0;
    const followerPts = net === 'web' ? cleanChannelPts : cleanChannelPts.filter(hasObservedFollowers);
    if (followerPts.length > 0) {
      const firstPt = followerPts[0];
      const lastPt = followerPts[followerPts.length - 1];
      chanLatestFollowers = lastPt.followers;
      latestFollowers += lastPt.followers;
      followersObserved = true;
      if (followerPts.length > 1) {
        followersDelta += lastPt.followers - firstPt.followers;
        followersDeltaAvailable = true;
      }
    }

    let chanReach = 0;
    let chanInteractions = 0;
    for (const pt of cleanChannelPts) {
      chanReach += pt.reach;
      chanInteractions += pt.interactions;
      const existing = byDate.get(pt.date);
      if (existing) {
        existing.impressions += pt.impressions;
        existing.reach += pt.reach;
        existing.followers += pt.followers;
        existing.interactions += pt.interactions;
        existing.clicks += pt.clicks;
      } else {
        byDate.set(pt.date, { ...pt });
      }
    }

    if (net !== 'web' && (importsMetric(net, 'interactions') || importsMetric(net, 'reach') || importsMetric(net, 'followers'))) {
      hasSocialChannels = true;
      socialReach += chanReach;
      socialInteractions += chanInteractions;
      socialFollowers += chanLatestFollowers;
      if (chanInteractions > 0 && chanReach === 0) {
        socialMissingReachForInteractions = true;
      }
    }
  }

  const series = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  const impressions = series.reduce((sum, pt) => sum + pt.impressions, 0);
  const reach = series.reduce((sum, pt) => sum + pt.reach, 0);
  const interactions = series.reduce((sum, pt) => sum + pt.interactions, 0);
  const clicks = series.reduce((sum, pt) => sum + pt.clicks, 0);

  return {
    connected: true,
    connectedNetworks,
    hasLiveWeb,
    dateFrom,
    dateTo,
    series,
    impressions,
    reach,
    interactions,
    clicks,
    latestFollowers,
    followersDelta,
    followersObserved,
    followersDeltaAvailable,
    hasSocialChannels,
    socialReach,
    socialInteractions,
    socialFollowers,
    socialMissingReachForInteractions,
    postsPublished,
    deliveriesPublished,
    unavailable
  };
}
