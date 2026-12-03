import type {
  BeeloftDatabase,
  CounterReading,
  DailyMetricField,
  MetricCoverageNote,
  MetricTotalSnapshot,
  NetworkKey,
  NetworkMetricSnapshot
} from '../types.js';

/**
 * Provider counters such as YouTube viewCount, TikTok view_count, Twitch VOD view_count or post like
 * counts are lifetime totals. They are never a measurement of one day. This module keeps them in
 * explicitly named snapshots, separate from the daily series, and derives a daily figure only from
 * the observed change between two consecutive daily observations of the same provider object.
 *
 * Rules:
 * - The first observation of an object has no baseline: its interval is unavailable (not zero).
 * - A change is attributed to a day only when the baseline was observed on the previous UTC day.
 *   A longer gap spans several days and cannot be assigned to one of them, so it stays unavailable.
 * - Re-syncing on the same day keeps the earlier-day baseline, so the day's value is replaced by a
 *   complete, larger measurement of the same interval instead of being added again.
 */

const MAX_TRACKED_OBJECTS = 400;
const OBJECT_RETENTION_DAYS = 120;

export function previousUtcDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - 86400000).toISOString().slice(0, 10);
}

export function getNetworkSnapshot(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey
): NetworkMetricSnapshot {
  if (!workspace.metricSnapshots) workspace.metricSnapshots = {};
  const blogKey = String(blogId);
  if (!workspace.metricSnapshots[blogKey]) workspace.metricSnapshots[blogKey] = {};
  let snap = workspace.metricSnapshots[blogKey][network];
  if (!snap || typeof snap !== 'object') {
    snap = { schema: 1, objects: {}, totals: {} };
    workspace.metricSnapshots[blogKey][network] = snap;
  }
  if (!snap.objects) snap.objects = {};
  if (!snap.totals) snap.totals = {};
  return snap;
}

/**
 * Flags the daily values a pre-audit sync wrote for this network as invalid, exactly once.
 * The numbers stay in storage for audit purposes but are excluded from every sum until a real
 * dated measurement overwrites them.
 */
export function invalidateLegacyDailyFields(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  fields: DailyMetricField[],
  nowIso: string
): void {
  const snap = getNetworkSnapshot(workspace, blogId, network);
  if (snap.legacyInvalidatedAt) return;
  snap.legacyInvalidatedAt = nowIso;
  const rows = workspace.metricsSeries[String(blogId)]?.[network] ?? [];
  for (const row of rows) {
    const merged = new Set<DailyMetricField>([...(row.invalid ?? []), ...fields]);
    row.invalid = Array.from(merged);
  }
}

export function recordMetricTotal(
  snap: NetworkMetricSnapshot,
  key: string,
  total: MetricTotalSnapshot
): void {
  snap.totals[key] = total;
}

export interface CounterDeltaResult {
  /** Observed increase per metric, present only for metrics with at least one covered object. */
  delta: CounterReading;
  objectsObserved: number;
  /** Objects whose baseline is from the previous UTC day. */
  objectsCovered: number;
  /** Objects seen for the first time (no baseline: interval unavailable). */
  objectsFirstSeen: number;
  /** Objects whose baseline is older than one day (change spans several days: unavailable). */
  objectsWithGap: number;
}

export function observeCounters(
  snap: NetworkMetricSnapshot,
  today: string,
  nowIso: string,
  readings: Array<{ id: string; values: CounterReading }>
): CounterDeltaResult {
  const yesterday = previousUtcDate(today);
  const result: CounterDeltaResult = {
    delta: {},
    objectsObserved: readings.length,
    objectsCovered: 0,
    objectsFirstSeen: 0,
    objectsWithGap: 0
  };

  for (const reading of readings) {
    const values: CounterReading = {};
    for (const key of ['views', 'impressions', 'interactions'] as const) {
      const raw = reading.values[key];
      if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) values[key] = Math.round(raw);
    }
    const existing = snap.objects[reading.id];
    if (!existing) {
      snap.objects[reading.id] = { latest: { date: today, at: nowIso, values } };
      result.objectsFirstSeen += 1;
      continue;
    }
    if (existing.latest.date < today) {
      existing.previous = existing.latest;
    }
    existing.latest = { date: today, at: nowIso, values };

    const baseline = existing.previous;
    if (!baseline) {
      result.objectsFirstSeen += 1;
      continue;
    }
    if (baseline.date !== yesterday) {
      result.objectsWithGap += 1;
      continue;
    }
    result.objectsCovered += 1;
    for (const key of ['views', 'impressions', 'interactions'] as const) {
      const cur = values[key];
      const prev = baseline.values[key];
      if (typeof cur !== 'number' || typeof prev !== 'number') continue;
      result.delta[key] = (result.delta[key] ?? 0) + Math.max(0, cur - prev);
    }
  }

  pruneObjects(snap, today);
  return result;
}

function pruneObjects(snap: NetworkMetricSnapshot, today: string): void {
  const cutoff = new Date(Date.parse(`${today}T00:00:00.000Z`) - OBJECT_RETENTION_DAYS * 86400000)
    .toISOString()
    .slice(0, 10);
  const entries = Object.entries(snap.objects).filter(([, obj]) => obj.latest.date >= cutoff);
  entries.sort(([, a], [, b]) => b.latest.at.localeCompare(a.latest.at));
  snap.objects = Object.fromEntries(entries.slice(0, MAX_TRACKED_OBJECTS));
}

export function recordCoverage(
  snap: NetworkMetricSnapshot,
  basis: MetricCoverageNote['basis'],
  objectLimit: number | null,
  observed: Pick<CounterDeltaResult, 'objectsObserved' | 'objectsCovered'>,
  nowIso: string
): void {
  snap.coverage = {
    basis,
    objectLimit,
    objectsObserved: observed.objectsObserved,
    objectsCovered: observed.objectsCovered,
    observedAt: nowIso
  };
}

/** Human-readable coverage label appended to a channel sync detail. */
export function describeCoverage(result: CounterDeltaResult, noun: string, limit: number | null): string {
  const scope = limit ? `${result.objectsObserved} most recent ${noun} (limit ${limit})` : `${result.objectsObserved} ${noun}`;
  if (result.objectsCovered === 0) {
    return `daily change unavailable until a second consecutive daily sync of the ${scope}`;
  }
  return `daily change observed on ${result.objectsCovered} of ${scope}`;
}

/**
 * Pre-audit syncs copied the profile count read at sync time onto every historical row of the
 * reporting window. Those values are not observations of their dates: flag them once so they are
 * neither a growth baseline nor a latest audience. The numbers stay in storage.
 */
export function invalidateBackfilledFollowers(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  today: string,
  nowIso: string
): void {
  const snap = getNetworkSnapshot(workspace, blogId, network);
  if (snap.followersBackfillInvalidatedAt) return;
  snap.followersBackfillInvalidatedAt = nowIso;
  for (const row of workspace.metricsSeries[String(blogId)]?.[network] ?? []) {
    if (row.date < today && row.followersObserved === undefined) row.followersObserved = false;
  }
}

/** Records what the latest sync could not refresh, separately from the values it left untouched. */
export function recordSyncStatus(snap: NetworkMetricSnapshot, nowIso: string, unavailable: string[]): void {
  const unique = Array.from(new Set(unavailable));
  snap.lastSync = { at: nowIso, status: unique.length > 0 ? 'partial' : 'complete', unavailable: unique };
}

export function partialNote(unavailable: string[]): string {
  const unique = Array.from(new Set(unavailable));
  return unique.length > 0 ? ` [partial sync: ${unique.join(', ')} not returned; earlier values kept]` : '';
}
