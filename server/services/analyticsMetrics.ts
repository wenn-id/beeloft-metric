import type {
  BeeloftDatabase,
  Brand,
  DailyMetricPoint,
  NetworkKey,
  PlatformRepository
} from '../types.js';
import { analyticsImportReason, importsMetric, unavailableFields, type CoverageField } from './metricCoverage.js';
import { UNATTRIBUTED_ACCOUNT, connectedAccountKey, listMetricAccounts, rowAccountKey } from './metricAccounts.js';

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
  if (pt.accountId !== undefined) clean.accountId = pt.accountId;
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
  /**
   * Every provider account whose stored observations fall in the window, connected today or not.
   * Past periods are read from what was measured for them, independent of today's credentials.
   */
  accounts: MetricAccountSummary[];
  /** Selected networks that have stored history in the window but no live connection today. */
  historicalNetworks: NetworkKey[];
}

export interface MetricAccountSummary {
  network: NetworkKey;
  accountId: string;
  handle: string | null;
  /** The account connected to this network right now. */
  current: boolean;
  /** Rows stored before account attribution existed, after their account was already disconnected. */
  ambiguous: boolean;
  firstDate: string;
  lastDate: string;
  series: DailyMetricPoint[];
}

/** Networks (other than the website) holding at least one stored observation in the window. */
export function networksWithHistory(
  workspace: BeeloftDatabase,
  blogId: number,
  dateFrom: string,
  dateTo: string
): NetworkKey[] {
  const map = workspace.metricsSeries[String(blogId)] ?? {};
  return (Object.keys(map) as NetworkKey[]).filter(
    (net) => net !== 'web' && (map[net] ?? []).some((pt) => pt.date >= dateFrom && pt.date <= dateTo)
  );
}

export async function computeCanonicalBrandMetrics(params: {
  repo: PlatformRepository;
  workspace: BeeloftDatabase;
  brand: Brand;
  network?: string;
  dateFrom: string;
  dateTo: string;
  fillMissingDates?: boolean;
  /** Restrict a single-network read to one provider account. */
  accountId?: string;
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
  // Historical eligibility comes from stored observations, not from today's connected flags:
  // disconnecting or replacing an account must not change what a past period reports.
  const historyNetworks = networksWithHistory(workspace, brand.blogId, dateFrom, dateTo).filter(
    (net) => Boolean(brand.connections[net])
  );
  const historicalNetworks = historyNetworks.filter((net) => !connectedNetworks.includes(net));
  const accountFilter = (params.accountId || '').trim() || null;
  const postsPublished = countPublishedPostsInRange(workspace, brand.blogId, dateFrom, dateTo);
  const deliveriesPublished = countPublishedDeliveriesInRange(
    workspace,
    brand.blogId,
    dateFrom,
    dateTo
  );

  let selectedNetworks: NetworkKey[];
  if (network === 'brandSummary') {
    if (connectedNetworks.length === 0 && historicalNetworks.length === 0) {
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
        unavailable: [],
        accounts: [],
        historicalNetworks: []
      };
    }
    selectedNetworks = [...connectedNetworks, ...historicalNetworks];
  } else {
    const targetConn = brand.connections[network as NetworkKey];
    const targetConnected = Boolean(
      targetConn?.connected || (network === 'web' && hasLiveWeb) || historicalNetworks.includes(network as NetworkKey)
    );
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
        unavailable: [],
        accounts: [],
        historicalNetworks: []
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
  const accounts: MetricAccountSummary[] = [];

  for (const net of selectedNetworks) {
    const missing = unavailableFields(net);
    if (missing.length > 0) {
      unavailable.push({ network: net, metrics: missing, reason: analyticsImportReason(net) ?? '' });
    }
    const rawPts = net === 'web' ? liveWebSeries : (brandSeriesMap[net] ?? []);
    const currentKey = connectedAccountKey(brand, net);
    const accountRecords = listMetricAccounts(workspace, brand.blogId, net);
    const inWindow = rawPts
      .filter((pt) => pt.date >= dateFrom && pt.date <= dateTo)
      .filter((pt) => !accountFilter || net === 'web' || rowAccountKey(pt, currentKey, net) === accountFilter)
      .sort((a, b) => a.date.localeCompare(b.date));

    // One series per provider account. Within an account, same-date snapshots are deduplicated by
    // keeping the latest entry. Values flagged invalid (pre-audit lifetime/rolling/estimated totals
    // stamped on a date) are not measurements of that day and never enter a sum.
    const perAccount = new Map<string, Map<string, DailyMetricPoint>>();
    for (const pt of inWindow) {
      const key = rowAccountKey(pt, currentKey, net);
      if (!perAccount.has(key)) perAccount.set(key, new Map());
      const clean = withoutInvalidFields(pt);
      if (missing.length === 0) {
        perAccount.get(key)!.set(pt.date, clean);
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
      perAccount.get(key)!.set(pt.date, masked);
    }

    const cleanChannelPts: DailyMetricPoint[] = [];
    let chanLatestFollowers = 0;
    for (const [accountKey, byAccountDate] of perAccount) {
      const accountPts = Array.from(byAccountDate.values()).sort((a, b) => a.date.localeCompare(b.date));
      cleanChannelPts.push(...accountPts);
      const record = accountRecords.find((a) => a.accountId === accountKey);
      // A connection without a provider account id keeps its rows unkeyed; they are still its own.
      const isCurrent =
        net === 'web' ||
        (Boolean(brand.connections[net]?.connected) && accountKey === (currentKey ?? UNATTRIBUTED_ACCOUNT));
      if (net !== 'web') {
        accounts.push({
          network: net,
          accountId: accountKey,
          handle:
            record?.handle ?? (isCurrent ? (brand.connections[net]?.accountHandle ?? null) : null),
          current: isCurrent,
          ambiguous: accountKey === UNATTRIBUTED_ACCOUNT && !isCurrent,
          firstDate: accountPts[0].date,
          lastDate: accountPts[accountPts.length - 1].date,
          series: accountPts
        });
      }

      // Audience size and net change use only rows whose count was observed on that date. A row that
      // merely carries other metrics (or an unknown count stored as 0) is neither the latest audience
      // nor a growth baseline, so a failed or first-ever profile read cannot appear as a loss or gain.
      // Web rows are first-party daily visitor counts and are always measurements of their day.
      // An account that was disconnected or replaced inside the window no longer has an audience at
      // the end of it: its count is not added to the account that took its place.
      const endedDate = isCurrent
        ? null
        : record?.endedAt
          ? record.endedAt.slice(0, 10)
          : accountPts[accountPts.length - 1].date;
      const liveAtWindowEnd = endedDate === null || endedDate > dateTo;
      const followerPts = net === 'web' ? accountPts : accountPts.filter(hasObservedFollowers);
      if (followerPts.length > 0 && liveAtWindowEnd) {
        const firstPt = followerPts[0];
        const lastPt = followerPts[followerPts.length - 1];
        chanLatestFollowers += lastPt.followers;
        latestFollowers += lastPt.followers;
        followersObserved = true;
        if (followerPts.length > 1) {
          followersDelta += lastPt.followers - firstPt.followers;
          followersDeltaAvailable = true;
        }
      }
    }
    cleanChannelPts.sort((a, b) => a.date.localeCompare(b.date));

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
        const { accountId: _account, ...rest } = pt;
        byDate.set(pt.date, { ...rest });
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
    unavailable,
    accounts,
    historicalNetworks: historicalNetworks.filter((net) => selectedNetworks.includes(net))
  };
}
