import { resolveSafeTimeZone, zonedLocalToUtcIso } from './timezone.js';

/**
 * Reporting-day resolution. A brand's reporting day is a calendar day in the brand's own timezone.
 * Raw events and receipts are bucketed into it. A provider's pre-aggregated day is indivisible: it
 * keeps the provider's own day and timezone, labelled by the day it closes, and that convention is
 * exposed next to the numbers instead of being re-cut into the brand's days.
 */

/** Meta (Facebook, Instagram, Threads) daily insights are cut at midnight Pacific time. */
export const META_REPORTING_TIME_ZONE = 'America/Los_Angeles';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
const formatters = new Map<string, Intl.DateTimeFormat>();
const dateOnlyFormatters = new Map<string, Intl.DateTimeFormat>();
/** Maps `${timeZone}|${utcDayIndex}` -> fixed UTC offset in minutes, or null on DST transition days. */
const dayOffsetCache = new Map<string, number | null>();
const MAX_FMT_CACHE = 512;
const MAX_DAY_OFFSET_CACHE = 4096;

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    });
    if (formatters.size >= MAX_FMT_CACHE) formatters.clear();
    formatters.set(timeZone, fmt);
  }
  return fmt;
}

function dateOnlyFormatterFor(timeZone: string): Intl.DateTimeFormat {
  let fmt = dateOnlyFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    if (dateOnlyFormatters.size >= MAX_FMT_CACHE) dateOnlyFormatters.clear();
    dateOnlyFormatters.set(timeZone, fmt);
  }
  return fmt;
}

function zonedParts(utcMs: number, timeZone: string): Record<string, number> {
  const map: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(new Date(utcMs))) {
    if (part.type !== 'literal') map[part.type] = Number(part.value);
  }
  if (map.hour === 24) map.hour = 0;
  return map;
}

/**
 * Fast UTC offset lookup for constant-offset UTC days (365/365 days in non-DST zones like
 * Asia/Jakarta, 363/365 days in DST zones). Returns null on DST transition days so callers
 * fall back to exact Intl formatting.
 */
export function fastZoneOffsetMinutes(utcMs: number, safeTz: string): number | null {
  if (safeTz === 'UTC') return 0;
  const dayIdx = Math.floor(utcMs / DAY_MS);
  const key = `${safeTz}|${dayIdx}`;
  const cached = dayOffsetCache.get(key);
  if (cached !== undefined) return cached;
  const startOff = zoneOffsetMinutes(dayIdx * DAY_MS, safeTz);
  const endOff = zoneOffsetMinutes((dayIdx + 1) * DAY_MS - 1000, safeTz);
  const resolved = startOff === endOff ? startOff : null;
  if (dayOffsetCache.size >= MAX_DAY_OFFSET_CACHE) dayOffsetCache.clear();
  dayOffsetCache.set(key, resolved);
  return resolved;
}

/** Calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function localDateOf(instant: number | string, timeZone?: string | null): string {
  const ms = typeof instant === 'number' ? instant : Date.parse(instant);
  if (!Number.isFinite(ms)) return '';
  const tz = resolveSafeTimeZone(timeZone);
  if (tz === 'UTC') return new Date(ms).toISOString().slice(0, 10);
  const fastOff = fastZoneOffsetMinutes(ms, tz);
  if (fastOff !== null) {
    return new Date(ms + fastOff * 60000).toISOString().slice(0, 10);
  }
  let y = '';
  let m = '';
  let d = '';
  for (const part of dateOnlyFormatterFor(tz).formatToParts(new Date(ms))) {
    if (part.type === 'year') y = part.value;
    else if (part.type === 'month') m = part.value;
    else if (part.type === 'day') d = part.value;
  }
  return `${y.length < 4 ? y.padStart(4, '0') : y}-${m.length < 2 ? m.padStart(2, '0') : m}-${d.length < 2 ? d.padStart(2, '0') : d}`;
}

/** Minutes east of UTC at an instant (whole minutes; reporting needs no finer resolution). */
export function zoneOffsetMinutes(utcMs: number, timeZone: string): number {
  if (timeZone === 'UTC') return 0;
  const whole = Math.floor(utcMs / 1000) * 1000;
  const p = zonedParts(whole, timeZone);
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - whole) / 60000);
}

/** Calendar arithmetic on a date label, independent of any timezone. */
export function shiftIsoDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The instant a local calendar day starts (a skipped local midnight resolves forward). */
export function localDayStartUtcMs(date: string, timeZone?: string | null): number {
  const tz = resolveSafeTimeZone(timeZone);
  if (tz === 'UTC') return Date.parse(`${date}T00:00:00.000Z`);
  const iso = zonedLocalToUtcIso(`${date}T00:00`, tz, { dstGapPolicy: 'shift-forward' });
  return iso ? Date.parse(iso) : Date.parse(`${date}T00:00:00.000Z`);
}

export interface LocalDayBounds {
  timeZone: string;
  /** Inclusive start: local midnight of `dateFrom`. */
  sinceIso: string;
  /** Exclusive end: local midnight after `dateTo`. The interval is half-open. */
  untilExclusiveIso: string;
  /** `untilExclusiveIso` minus one millisecond, for inclusive `<=` comparisons on ISO timestamps. */
  untilInclusiveIso: string;
}

/**
 * The UTC interval covered by the local days `dateFrom`..`dateTo`, resolved once per request.
 * Half-open, so a 23- or 25-hour DST day is covered exactly once.
 */
export function resolveLocalDayBounds(dateFrom: string, dateTo: string, timeZone?: string | null): LocalDayBounds {
  const tz = resolveSafeTimeZone(timeZone);
  const sinceMs = localDayStartUtcMs(dateFrom, tz);
  const untilMs = localDayStartUtcMs(shiftIsoDate(dateTo, 1), tz);
  return {
    timeZone: tz,
    sinceIso: new Date(sinceMs).toISOString(),
    untilExclusiveIso: new Date(untilMs).toISOString(),
    untilInclusiveIso: new Date(untilMs - 1).toISOString()
  };
}

export interface ZoneOffsetSegment {
  /** Exclusive end of the segment; null for the last one. */
  untilIso: string | null;
  offsetMinutes: number;
}

/**
 * Splits [sinceIso, untilIso] into runs of constant UTC offset (one run unless a DST transition
 * falls inside). A whole range can then be scanned once with a per-row local-day mapping.
 */
export function zoneOffsetSegments(sinceIso: string, untilIso: string, timeZone?: string | null): ZoneOffsetSegment[] {
  const tz = resolveSafeTimeZone(timeZone);
  const startMs = Date.parse(sinceIso);
  const endMs = Date.parse(untilIso);
  if (tz === 'UTC' || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return [{ untilIso: null, offsetMinutes: tz === 'UTC' ? 0 : zoneOffsetMinutes(Number.isFinite(startMs) ? startMs : Date.now(), tz) }];
  }
  const segments: ZoneOffsetSegment[] = [];
  let cursor = startMs;
  let offset = zoneOffsetMinutes(cursor, tz);
  while (cursor < endMs) {
    const next = Math.min(cursor + DAY_MS, endMs);
    const nextOffset = zoneOffsetMinutes(next, tz);
    if (nextOffset !== offset) {
      // Locate the transition to the minute.
      let lo = cursor;
      let hi = next;
      while (hi - lo > 60000) {
        const mid = Math.floor((lo + hi) / 2 / 60000) * 60000;
        if (zoneOffsetMinutes(mid, tz) === offset) lo = mid;
        else hi = mid;
      }
      segments.push({ untilIso: new Date(hi).toISOString(), offsetMinutes: offset });
      offset = zoneOffsetMinutes(hi, tz);
      cursor = hi;
      continue;
    }
    cursor = next;
  }
  segments.push({ untilIso: null, offsetMinutes: offset });
  return segments;
}

const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * SQLite expression mapping an ISO-UTC timestamp column to its local calendar day. Built only from
 * validated instants and integer offsets, so it is safe to inline (D1 caps bound parameters).
 */
export function localDaySqlExpr(column: string, segments: ZoneOffsetSegment[]): string {
  if (!/^[a-z_]+$/.test(column)) throw new Error('Invalid column name for local day expression.');
  const dayExpr = (offset: number) => {
    if (!Number.isInteger(offset) || Math.abs(offset) > 16 * 60) throw new Error('Invalid timezone offset.');
    return offset === 0 ? `substr(${column}, 1, 10)` : `date(${column}, '${offset >= 0 ? '+' : '-'}${Math.abs(offset)} minutes')`;
  };
  if (segments.length === 1) return dayExpr(segments[0].offsetMinutes);
  const whens = segments.slice(0, -1).map((seg) => {
    if (!seg.untilIso || !ISO_INSTANT_RE.test(seg.untilIso)) throw new Error('Invalid segment boundary.');
    return `WHEN ${column} < '${seg.untilIso}' THEN ${dayExpr(seg.offsetMinutes)}`;
  });
  return `CASE ${whens.join(' ')} ELSE ${dayExpr(segments[segments.length - 1].offsetMinutes)} END`;
}

/** Local day of a row timestamp, using the same segments as `localDaySqlExpr`. */
export function localDayFromSegments(createdAtIso: string, segments: ZoneOffsetSegment[]): string {
  const seg = segments.find((s) => s.untilIso === null || createdAtIso < s.untilIso) ?? segments[segments.length - 1];
  return new Date(Date.parse(createdAtIso) + seg.offsetMinutes * 60000).toISOString().slice(0, 10);
}

/**
 * The provider reporting day closed by a period-end timestamp. A Meta daily value whose `end_time`
 * is 2026-12-02T08:00:00Z is the complete Pacific day of Dec 1, not Dec 2.
 */
export function providerDayClosedBy(endTime: string, providerTimeZone: string = META_REPORTING_TIME_ZONE): string | null {
  const endMs = Date.parse(endTime);
  if (!Number.isFinite(endMs)) return null;
  return localDateOf(endMs - 1000, providerTimeZone);
}

/**
 * Day of a stored timestamp in the brand's timezone. A value without an explicit offset is a
 * wall-clock time already expressed in the brand's zone, so its date prefix is the day.
 */
export function brandDayOfTimestamp(raw: string | null | undefined, timeZone?: string | null): string {
  const value = (raw || '').trim();
  if (!value) return '';
  if (/([zZ]|[+-]\d{2}:?\d{2})$/.test(value) && value.length > 10) {
    const day = localDateOf(value, timeZone);
    if (day) return day;
  }
  const prefix = value.slice(0, 10);
  return ISO_DATE_RE.test(prefix) ? prefix : '';
}

export interface DayConvention {
  /** Brand reporting timezone: website events, published posts and sync-day observations. */
  timeZone: string;
  /** Channels whose daily values are the provider's own pre-aggregated days. */
  providerDays: Array<{ network: string; timeZone: string; note: string }>;
}
