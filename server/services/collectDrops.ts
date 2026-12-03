import type { CollectDropDay, PlatformRepository } from '../types.js';

/**
 * Aggregate telemetry of collector requests rejected by a rate limit (#142).
 *
 * The limits themselves are unchanged. What was missing is a completeness signal: a rejected beacon
 * left no trace, so a capped day looked like a quiet day. Rejections are counted per brand, UTC day
 * and reason. To keep rejected requests cheap, the aggregate is written at sparse checkpoints of
 * the rate-limit bucket's own overflow (the 1st, 2nd, 4th, 8th ... rejected request of a window),
 * each adding the rejections since the previous checkpoint. The stored number is therefore a lower
 * bound: at least half of, and never more than, the requests actually rejected.
 */

/** Drop counters expire with the raw web events they qualify. */
export const COLLECT_DROP_RETENTION_DAYS = 91;

const PREFIX = 'drop:collect:';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function collectDropPrefix(blogId: number): string {
  return `${PREFIX}${blogId}:`;
}

export function collectDropKey(blogId: number, day: string, reason: 'ip' | 'key'): string {
  return `${collectDropPrefix(blogId)}${day}:${reason}`;
}

/** Folds stored counter rows (`drop:collect:<blogId>:<day>:<reason>`) into one entry per day. */
export function foldCollectDrops(rows: Array<{ key: string; count: number }>): CollectDropDay[] {
  const byDay = new Map<string, CollectDropDay>();
  for (const row of rows) {
    const [day, reason] = row.key.split(':').slice(-2);
    if (!day || !DAY_RE.test(day) || (reason !== 'ip' && reason !== 'key')) continue;
    const entry = byDay.get(day) ?? { day, ipLimited: 0, keyLimited: 0 };
    if (reason === 'ip') entry.ipLimited += row.count;
    else entry.keyLimited += row.count;
    byDay.set(day, entry);
  }
  return Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * Rejections to add to the aggregate when a bucket's overflow reaches `overBy` (1 = the first
 * rejected request of the window). Non-zero only at checkpoints 1, 2, 4, 8, ...; the amounts sum to
 * `overBy` at every checkpoint.
 */
export function collectDropCheckpoint(overBy: number): number {
  if (!Number.isInteger(overBy) || overBy < 1) return 0;
  if ((overBy & (overBy - 1)) !== 0) return 0;
  return overBy === 1 ? 1 : overBy / 2;
}

/**
 * Records a rate-limited collector request at a checkpoint. Never throws and never changes the
 * rejection: telemetry must not turn a 429 into an error or into an accepted event.
 */
export async function noteCollectDrop(params: {
  repo: PlatformRepository;
  overBy: number;
  reason: 'ip' | 'key';
  trackingKey: unknown;
}): Promise<void> {
  const add = collectDropCheckpoint(params.overBy);
  if (add === 0) return;
  try {
    const trackingKey = typeof params.trackingKey === 'string' ? params.trackingKey.trim() : '';
    if (!trackingKey || trackingKey.length > 128) return;
    // An unknown tracking key belongs to no brand: nothing to attribute, nothing stored.
    const brand = await params.repo.getBrandByTrackingKey(trackingKey);
    if (!brand) return;
    await params.repo.recordCollectDrops(brand.blogId, new Date().toISOString().slice(0, 10), params.reason, add);
  } catch {
    // Completeness telemetry is best effort.
  }
}

/** Total of a brand's recorded rejections over a list of days, with the number of affected days. */
export function summarizeCollectDrops(days: CollectDropDay[]): { rejectedRequests: number; days: number } {
  const affected = days.filter((d) => d.ipLimited + d.keyLimited > 0);
  return {
    rejectedRequests: affected.reduce((sum, d) => sum + d.ipLimited + d.keyLimited, 0),
    days: affected.length
  };
}
