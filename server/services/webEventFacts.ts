import type { WebEventRow } from '../types.js';
import { isWebClickEvent, isWebInteractionEvent, isWebPageviewEvent } from './webEventProducers.js';

/**
 * Retention of website history. Raw web events are kept for a bounded time; before a raw event is
 * removed its additive facts (pageviews, interactions, clicks) are materialised into a UTC
 * quarter-hour bucket of its brand. Every real UTC offset is a multiple of 15 minutes, so the
 * buckets can be read back into the calendar days of any brand timezone.
 *
 * Coverage rule: retention only ever removes whole buckets, and a bucket is materialised in the same
 * step that removes its raw events. A bucket is therefore either entirely raw or entirely
 * materialised, and the two sources never overlap: adding them is exact, taking a maximum is not.
 *
 * Visitor identities are not kept beyond raw retention, so distinct visitors cannot be recomputed
 * for a day that is (partly) materialised: its unique reach is unavailable, never a guess.
 */

export const WEB_EVENT_RETENTION_DAYS = 90;
export const WEB_FACT_BUCKET_MS = 15 * 60 * 1000;
/** Raw history materialised and removed per retention run (bounded batch). */
export const WEB_RETENTION_BATCH_MS = 7 * 86400000;

export interface WebFactTotals {
  impressions: number;
  interactions: number;
  clicks: number;
}

export interface WebFactDay extends WebFactTotals {
  date: string;
}

export interface WebHistoryCoverage {
  /**
   * Website history before this instant was removed without being materialised (retention ran
   * before facts were kept). null = no retention run has happened on this store yet.
   */
  retainedFromIso: string | null;
}

export function floorToFactBucketMs(ms: number): number {
  return Math.floor(ms / WEB_FACT_BUCKET_MS) * WEB_FACT_BUCKET_MS;
}

/** ISO instant of the bucket an event belongs to (its start). */
export function factBucketOf(createdAtIso: string): string {
  return new Date(floorToFactBucketMs(Date.parse(createdAtIso))).toISOString();
}

/** SQL twin of `factBucketOf` for an ISO-UTC `created_at` column. */
export const FACT_BUCKET_SQL =
  "(substr(created_at, 1, 14) || printf('%02d', (CAST(substr(created_at, 15, 2) AS INTEGER) / 15) * 15) || ':00.000Z')";

/** Additive facts of one event; the same classification as the live daily aggregate. */
export function factsOfEvent(ev: Pick<WebEventRow, 'eventType' | 'eventName'>): WebFactTotals {
  return {
    impressions: isWebPageviewEvent(ev) ? 1 : 0,
    interactions: isWebInteractionEvent(ev) ? 1 : 0,
    clicks: isWebClickEvent(ev) ? 1 : 0
  };
}

/**
 * The retention step for one run: everything before `windowEndIso` (exclusive, bucket-aligned) is
 * materialised and removed. Bounded to one batch of history starting at the oldest raw event.
 */
export function resolveRetentionWindow(
  nowMs: number,
  retentionDays: number,
  oldestRawIso: string | null
): { windowEndIso: string; cutoffIso: string; retainedFromIso: string } {
  const cutoffMs = floorToFactBucketMs(nowMs - retentionDays * 86400000);
  const oldestMs = oldestRawIso ? Date.parse(oldestRawIso) : Number.NaN;
  const windowEndMs =
    Number.isFinite(oldestMs) && oldestMs < cutoffMs
      ? Math.min(cutoffMs, floorToFactBucketMs(oldestMs) + WEB_RETENTION_BATCH_MS)
      : cutoffMs;
  const retainedFromMs = Number.isFinite(oldestMs) ? Math.min(floorToFactBucketMs(oldestMs), cutoffMs) : cutoffMs;
  return {
    windowEndIso: new Date(windowEndMs).toISOString(),
    cutoffIso: new Date(cutoffMs).toISOString(),
    retainedFromIso: new Date(retainedFromMs).toISOString()
  };
}
