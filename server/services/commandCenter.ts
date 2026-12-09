import type {
  ActionBriefItem,
  BeeloftDatabase,
  Brand,
  BrandCommandCenter,
  BrandMonthlyGoals,
  EvolutionPostRow,
  GoalPaceItem,
  GoalPaceStatus,
  NetworkKey,
  PlatformRepository
} from '../types.js';
import { computeCanonicalBrandMetrics } from './analyticsMetrics.js';
import { inferContentKind, resolveLocalDayAndHour } from './contentInsights.js';
import { selectPostsPublishedInWindow } from './postInventory.js';
import { presentPostRows } from './postMetrics.js';
import { localDateOf, shiftIsoDate } from './reportingDay.js';

const COMPOSER_NETWORKS = new Set<NetworkKey>([
  'instagram',
  'tiktok',
  'youtube',
  'linkedin',
  'twitter',
  'facebook'
]);

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
] as const;

const MAX_GOAL_VALUE = 100_000_000;

export function emptyMonthlyGoals(): BrandMonthlyGoals {
  return {
    postsTarget: null,
    reachTarget: null,
    followersDeltaTarget: null,
    clicksTarget: null
  };
}

export function normalizeMonthlyGoals(raw: BrandMonthlyGoals | undefined): BrandMonthlyGoals {
  if (!raw) return emptyMonthlyGoals();
  const clean = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.min(MAX_GOAL_VALUE, Math.round(n));
  };
  return {
    postsTarget: clean(raw.postsTarget),
    reachTarget: clean(raw.reachTarget),
    followersDeltaTarget: clean(raw.followersDeltaTarget),
    clicksTarget: clean(raw.clicksTarget),
    ...(raw.updatedAt ? { updatedAt: raw.updatedAt } : {})
  };
}

export function validateMonthlyGoalsInput(
  body: Record<string, unknown>
): { ok: true; goals: BrandMonthlyGoals } | { ok: false; error: string } {
  const fields: Array<keyof Pick<BrandMonthlyGoals, 'postsTarget' | 'reachTarget' | 'followersDeltaTarget' | 'clicksTarget'>> = [
    'postsTarget',
    'reachTarget',
    'followersDeltaTarget',
    'clicksTarget'
  ];
  const out: BrandMonthlyGoals = emptyMonthlyGoals();
  for (const field of fields) {
    const raw = body[field];
    if (raw === undefined || raw === null || raw === '') {
      out[field] = null;
      continue;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > MAX_GOAL_VALUE) {
      return {
        ok: false,
        error: `${field} must be empty or a whole number between 1 and ${MAX_GOAL_VALUE.toLocaleString('en-US')}.`
      };
    }
    out[field] = n;
  }
  out.updatedAt = new Date().toISOString();
  return { ok: true, goals: out };
}

export function computeMonthBounds(timeZone: string, nowMs: number): {
  monthKey: string;
  monthLabel: string;
  monthStart: string;
  today: string;
  dayOfMonth: number;
  daysInMonth: number;
  daysRemaining: number;
} {
  const today = localDateOf(nowMs, timeZone);
  const [yStr, mStr, dStr] = today.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const dayOfMonth = Number(dStr);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const daysRemaining = Math.max(0, daysInMonth - dayOfMonth);
  const monthKey = `${yStr}-${mStr}`;
  const monthLabel = `${MONTH_NAMES[Math.max(0, Math.min(11, month - 1))]} ${year}`;
  const monthStart = `${monthKey}-01`;
  return { monthKey, monthLabel, monthStart, today, dayOfMonth, daysInMonth, daysRemaining };
}

function formatHourRange(hourBlock: number): string {
  const start = String(hourBlock * 4).padStart(2, '0');
  const end = String((hourBlock + 1) * 4).padStart(2, '0');
  return `${start}:00-${end}:00`;
}

/**
 * Computes the next upcoming `YYYY-MM-DDTHH:mm` in `timeZone` matching `(dayOfWeek 0..6, hourBlock 0..5)`.
 */
export function computeNextUpcomingLocalSlot(
  dayOfWeek: number,
  hourBlock: number,
  timeZone: string,
  nowMs: number
): string {
  const targetHour = Math.max(0, Math.min(20, hourBlock * 4));
  const nowParts = resolveLocalDayAndHour(new Date(nowMs).toISOString(), timeZone);
  const todayLocal = localDateOf(nowMs, timeZone);
  const currentDow = nowParts?.dayOfWeek ?? new Date(nowMs).getUTCDay();
  const currentHour = nowParts?.hour ?? new Date(nowMs).getUTCHours();

  let daysAhead = (dayOfWeek - currentDow + 7) % 7;
  if (daysAhead === 0 && currentHour >= targetHour) {
    daysAhead = 7;
  }
  const targetDate = shiftIsoDate(todayLocal, daysAhead);
  const hh = String(targetHour).padStart(2, '0');
  return `${targetDate}T${hh}:00`;
}

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function evaluateGoalPace(params: {
  key: GoalPaceItem['key'];
  label: string;
  unitSingular: string;
  unitPlural: string;
  target: number | null;
  actual: number | null;
  dayOfMonth: number;
  daysInMonth: number;
  daysRemaining: number;
  unavailableReason: string;
}): GoalPaceItem {
  const { key, label, unitSingular, unitPlural, target, actual, dayOfMonth, daysInMonth, daysRemaining, unavailableReason } = params;

  if (target === null || target <= 0) {
    return {
      key,
      label,
      target: null,
      actual,
      expectedByToday: null,
      progressPct: null,
      status: 'unset',
      note: actual !== null ? `${actual.toLocaleString('en-US')} so far · Set a monthly target` : 'Set a monthly target to track pace'
    };
  }

  const expectedByToday = Math.max(1, Math.round((target * dayOfMonth) / Math.max(1, daysInMonth)));

  if (actual === null) {
    return {
      key,
      label,
      target,
      actual: null,
      expectedByToday,
      progressPct: null,
      status: 'unavailable',
      note: unavailableReason
    };
  }

  const progressPct = Math.max(0, Number(((actual / target) * 100).toFixed(1)));
  let status: GoalPaceStatus;
  if (actual >= target) status = 'achieved';
  else if (actual >= expectedByToday * 0.85) status = 'on_track';
  else status = 'behind';

  const remaining = Math.max(0, target - actual);
  const unit = remaining === 1 ? unitSingular : unitPlural;
  let note: string;
  if (status === 'achieved') {
    note = `Goal reached (${actual.toLocaleString('en-US')} / ${target.toLocaleString('en-US')})`;
  } else if (status === 'on_track') {
    note = `${remaining.toLocaleString('en-US')} ${unit} left · ${daysRemaining}d remaining`;
  } else {
    note = `Behind pace (expected ${expectedByToday.toLocaleString('en-US')} by day ${dayOfMonth}) · ${remaining.toLocaleString('en-US')} ${unit} left`;
  }

  return {
    key,
    label,
    target,
    actual,
    expectedByToday,
    progressPct,
    status,
    note
  };
}

function preferredComposerNetwork(brand: Brand): NetworkKey {
  const priority: NetworkKey[] = ['instagram', 'tiktok', 'facebook', 'youtube', 'linkedin', 'twitter'];
  for (const net of priority) {
    if (brand.connections[net]?.connected) return net;
  }
  return 'instagram';
}

function compactHook(title: string | undefined): string {
  const clean = (title || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'your top post';
  return clean.length > 72 ? `${clean.slice(0, 69)}...` : clean;
}

export async function buildBrandCommandCenter(params: {
  repo: PlatformRepository;
  workspace: BeeloftDatabase;
  brand: Brand;
  postInventory?: EvolutionPostRow[];
  nowMs?: number;
}): Promise<BrandCommandCenter> {
  const { repo, workspace, brand, postInventory } = params;
  const nowMs = params.nowMs ?? Date.now();
  const timeZone = brand.timezone || 'UTC';
  const bounds = computeMonthBounds(timeZone, nowMs);
  const goals = normalizeMonthlyGoals(brand.monthlyGoals);

  // Month-to-date canonical metrics for honest reach / follower delta / clicks actuals.
  const mtd = await computeCanonicalBrandMetrics({
    repo,
    workspace,
    brand,
    network: 'brandSummary',
    dateFrom: bounds.monthStart,
    dateTo: bounds.today,
    fillMissingDates: false,
    postInventory,
    skipPublicationCounts: true
  });

  // Month-to-date published non-story social posts & reels.
  const mtdRows = selectPostsPublishedInWindow(
    workspace,
    brand,
    null,
    bounds.monthStart,
    bounds.today,
    postInventory
  ).filter((row) => inferContentKind(row) !== 'story');

  const hasMeasuredReach = mtd.series.some((pt) => pt.measured && pt.reach > 0) || mtd.reach > 0;
  const mtdReachActual = mtd.series.some((pt) => pt.measured) || hasMeasuredReach ? mtd.reach : null;
  const mtdFollowersDeltaActual = mtd.followersDeltaAvailable ? mtd.followersDelta : null;

  const hasSmartLinks = workspace.smartLinks.some((s) => s.blogId === brand.blogId);
  const hasClickTracking = Boolean(brand.connections.web?.connected || hasSmartLinks);
  const mtdClicksActual = hasClickTracking && mtd.series.some((pt) => pt.measured) ? mtd.clicks : null;

  const pace: GoalPaceItem[] = [
    evaluateGoalPace({
      key: 'posts',
      label: 'Published content',
      unitSingular: 'post',
      unitPlural: 'posts',
      target: goals.postsTarget,
      actual: mtdRows.length,
      dayOfMonth: bounds.dayOfMonth,
      daysInMonth: bounds.daysInMonth,
      daysRemaining: bounds.daysRemaining,
      unavailableReason: 'No published content recorded this month yet'
    }),
    evaluateGoalPace({
      key: 'reach',
      label: 'Monthly reach',
      unitSingular: 'reach',
      unitPlural: 'reach',
      target: goals.reachTarget,
      actual: mtdReachActual,
      dayOfMonth: bounds.dayOfMonth,
      daysInMonth: bounds.daysInMonth,
      daysRemaining: bounds.daysRemaining,
      unavailableReason: 'No daily reach measured this month yet'
    }),
    evaluateGoalPace({
      key: 'followersDelta',
      label: 'Net new followers',
      unitSingular: 'follower',
      unitPlural: 'followers',
      target: goals.followersDeltaTarget,
      actual: mtdFollowersDeltaActual,
      dayOfMonth: bounds.dayOfMonth,
      daysInMonth: bounds.daysInMonth,
      daysRemaining: bounds.daysRemaining,
      unavailableReason: 'Need at least 2 follower snapshots this month'
    })
  ];

  if (hasClickTracking || goals.clicksTarget !== null) {
    pace.push(
      evaluateGoalPace({
        key: 'clicks',
        label: 'Website & link clicks',
        unitSingular: 'click',
        unitPlural: 'clicks',
        target: goals.clicksTarget,
        actual: mtdClicksActual,
        dayOfMonth: bounds.dayOfMonth,
        daysInMonth: bounds.daysInMonth,
        daysRemaining: bounds.daysRemaining,
        unavailableReason: 'No click measurements recorded this month yet'
      })
    );
  }

  // Last 30 days non-story posts across connected channels for Weekly Action Brief & nextBestSlot.
  const lookbackStart = shiftIsoDate(bounds.today, -29);
  const recentRows = presentPostRows(
    selectPostsPublishedInWindow(workspace, brand, null, lookbackStart, bounds.today, postInventory).filter(
      (row) => inferContentKind(row) !== 'story'
    ),
    brand.engagementRatioMode
  );

  // Best upcoming slot across measured recent posts (prefers reach, falls back to views, then interactions).
  const reachRows = recentRows.filter((r) => typeof r.reach === 'number' && r.reach > 0);
  const viewRows = recentRows.filter((r) => typeof r.impressions === 'number' && r.impressions > 0);
  const scoreUnit: 'reach' | 'views' | 'interactions' =
    reachRows.length >= Math.max(1, Math.floor(viewRows.length / 2)) && reachRows.length > 0
      ? 'reach'
      : viewRows.length > 0
        ? 'views'
        : 'interactions';
  const scoreOf = (row: EvolutionPostRow): number | null => {
    if (scoreUnit === 'reach') return typeof row.reach === 'number' ? row.reach : null;
    if (scoreUnit === 'views') return typeof row.impressions === 'number' ? row.impressions : null;
    return typeof row.interactions === 'number' ? row.interactions : null;
  };

  const slotMap = new Map<string, { dayOfWeek: number; hourBlock: number; sum: number; count: number; netCounts: Map<NetworkKey, number> }>();
  for (const row of recentRows) {
    const score = scoreOf(row);
    if (score === null || score <= 0) continue;
    const lh = resolveLocalDayAndHour(row.publishedTime, timeZone);
    if (!lh) continue;
    const hourBlock = Math.floor(lh.hour / 4);
    const key = `${lh.dayOfWeek}|${hourBlock}`;
    const entry = slotMap.get(key) ?? { dayOfWeek: lh.dayOfWeek, hourBlock, sum: 0, count: 0, netCounts: new Map() };
    entry.sum += score;
    entry.count += 1;
    entry.netCounts.set(row.network, (entry.netCounts.get(row.network) ?? 0) + 1);
    slotMap.set(key, entry);
  }

  let nextBestSlot: BrandCommandCenter['nextBestSlot'] = null;
  let bestSlotAvg = -1;
  for (const entry of slotMap.values()) {
    const avg = Math.round(entry.sum / entry.count);
    if (avg > bestSlotAvg || (avg === bestSlotAvg && entry.count > (nextBestSlot?.sampleCount ?? 0))) {
      bestSlotAvg = avg;
      let topNet = preferredComposerNetwork(brand);
      let topNetCount = -1;
      for (const [net, c] of entry.netCounts.entries()) {
        if (COMPOSER_NETWORKS.has(net) && c > topNetCount) {
          topNet = net;
          topNetCount = c;
        }
      }
      nextBestSlot = {
        network: topNet,
        dayLabel: DAY_NAMES[entry.dayOfWeek],
        hourRange: formatHourRange(entry.hourBlock),
        localDateTime: computeNextUpcomingLocalSlot(entry.dayOfWeek, entry.hourBlock, timeZone, nowMs),
        sampleCount: entry.count,
        avgScore: avg,
        scoreUnit
      };
    }
  }

  // Deterministic Weekly Action Brief (up to 4 grounded actions, zero hallucinated metrics).
  const actionBrief: ActionBriefItem[] = [];
  const defaultNet = preferredComposerNetwork(brand);

  // 1. Sync / Auth health check
  const connectedConns = Object.values(brand.connections).filter((c) => c.connected);
  const unverifiedConns = connectedConns.filter((c) => c.network !== 'web' && c.verified === false);
  if (unverifiedConns.length > 0) {
    actionBrief.push({
      id: 'sync-auth-required',
      priority: 'high',
      category: 'sync_health',
      title: `Reconnect ${unverifiedConns.map((c) => c.label).join(', ')}`,
      detail: 'OAuth sign-in is incomplete, so automatic sync and daily metrics cannot update for this channel.',
      evidence: `${unverifiedConns.length} channel(s) unverified`,
      cta: { kind: 'connections', label: 'Fix connections' }
    });
  }

  // 2. Top breakout / winning post to remix
  const scoredRecent = recentRows
    .map((row) => ({ row, score: scoreOf(row) }))
    .filter((x): x is { row: EvolutionPostRow; score: number } => x.score !== null && x.score > 0);
  const medianScore = medianOf(scoredRecent.map((x) => x.score));
  const bestItem = scoredRecent.sort((a, b) => b.score - a.score)[0];
  if (bestItem && medianScore !== null && medianScore > 0) {
    const multiplier = Number((bestItem.score / medianScore).toFixed(1));
    const composerNet = COMPOSER_NETWORKS.has(bestItem.row.network) ? bestItem.row.network : defaultNet;
    const formatName = bestItem.row.format || 'post';
    const hook = compactHook(bestItem.row.title);
    actionBrief.push({
      id: `remix-${bestItem.row.id}`,
      priority: multiplier >= 1.5 ? 'positive' : 'medium',
      category: 'winner',
      title: multiplier >= 1.5 ? `Repeat your ${multiplier}x winning ${formatName.toLowerCase()} angle` : `Build a follow-up to your top ${formatName.toLowerCase()}`,
      detail: `"${hook}" reached ${bestItem.score.toLocaleString('en-US')} ${scoreUnit} on ${brand.connections[bestItem.row.network]?.label ?? bestItem.row.network}. Turn this topic into a fresh sequel.`,
      evidence: `${multiplier}x median · n=${scoredRecent.length} posts`,
      cta: {
        kind: 'planner',
        label: 'Remix in Planner',
        network: composerNet,
        suggestedLocalTime: nextBestSlot?.localDateTime,
        aiPrompt: `Create a fresh ${formatName} follow-up for ${composerNet} inspired by our top performing post: "${hook}". Keep a strong opening hook and clear call to action.`,
        sourcePostId: bestItem.row.id
      }
    });
  }

  // 3. Monthly content pace push
  const postsPace = pace.find((p) => p.key === 'posts');
  if (postsPace && postsPace.status === 'behind' && postsPace.target !== null && postsPace.actual !== null) {
    const remaining = Math.max(1, postsPace.target - postsPace.actual);
    const weeksLeft = Math.max(1, Math.ceil(bounds.daysRemaining / 7));
    const neededPerWeek = Math.ceil(remaining / weeksLeft);
    actionBrief.push({
      id: 'pace-posts-behind',
      priority: 'high',
      category: 'pace',
      title: `Schedule ${neededPerWeek} post(s)/week to hit your ${postsPace.target}-post goal`,
      detail: `You have published ${postsPace.actual} of ${postsPace.target} posts in ${bounds.monthLabel} with ${bounds.daysRemaining} day(s) left.`,
      evidence: `${postsPace.actual}/${postsPace.target} MTD`,
      cta: {
        kind: 'planner',
        label: 'Schedule next post',
        network: nextBestSlot?.network ?? defaultNet,
        suggestedLocalTime: nextBestSlot?.localDateTime,
        aiPrompt: `Write a high-engagement ${nextBestSlot?.network ?? defaultNet} post for ${brand.name} to keep our ${bounds.monthLabel} publishing cadence on track.`
      }
    });
  }

  // 4. Best posting slot opportunity
  if (nextBestSlot && actionBrief.length < 4) {
    actionBrief.push({
      id: `timing-${nextBestSlot.dayLabel}-${nextBestSlot.hourRange}`,
      priority: 'medium',
      category: 'timing',
      title: `Queue your next post for ${nextBestSlot.dayLabel} ${nextBestSlot.hourRange}`,
      detail: `Posts published in this window averaged ${nextBestSlot.avgScore.toLocaleString('en-US')} ${nextBestSlot.scoreUnit} (${timeZone}).`,
      evidence: `n=${nextBestSlot.sampleCount} ${nextBestSlot.sampleCount === 1 ? 'post' : 'posts'}${nextBestSlot.sampleCount < 3 ? ' · small sample' : ''}`,
      cta: {
        kind: 'planner',
        label: `Book ${nextBestSlot.dayLabel} slot`,
        network: nextBestSlot.network,
        suggestedLocalTime: nextBestSlot.localDateTime,
        aiPrompt: `Draft an engaging ${nextBestSlot.network} post for ${brand.name} scheduled for our best performing ${nextBestSlot.dayLabel} ${nextBestSlot.hourRange} window.`
      }
    });
  }

  // 5. Consistency check if 0 posts published in the last 7 days
  const last7Start = shiftIsoDate(bounds.today, -6);
  const last7Posts = recentRows.filter((r) => r.publishedAt.slice(0, 10) >= last7Start);
  if (last7Posts.length === 0 && actionBrief.length < 4) {
    actionBrief.push({
      id: 'consistency-7d-gap',
      priority: 'high',
      category: 'consistency',
      title: 'No social posts published in the last 7 days',
      detail: 'Keep your audience warm by queuing at least 1 post or reel for this week.',
      evidence: '0 posts in last 7d',
      cta: {
        kind: 'planner',
        label: 'Create post now',
        network: defaultNet,
        suggestedLocalTime: nextBestSlot?.localDateTime,
        aiPrompt: `Create a quick, engaging ${defaultNet} update for ${brand.name} to re-engage followers this week.`
      }
    });
  }

  return {
    monthLabel: bounds.monthLabel,
    monthKey: bounds.monthKey,
    dayOfMonth: bounds.dayOfMonth,
    daysInMonth: bounds.daysInMonth,
    daysRemaining: bounds.daysRemaining,
    goals,
    hasClickTracking,
    pace,
    actionBrief: actionBrief.slice(0, 4),
    nextBestSlot
  };
}
