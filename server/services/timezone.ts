const EXPLICIT_OFFSET_RE = /([zZ]|[+-]\d{2}:?\d{2})$/;
const LOCAL_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

export type DstGapPolicy = 'reject' | 'shift-forward';

export interface ZonedLocalResolution {
  ok: true;
  utcIso: string;
  localIso: string;
  shiftedFromGap: boolean;
}

export interface ZonedLocalError {
  ok: false;
  reason: 'invalid_format' | 'nonexistent_dst_time';
  error: string;
  suggestedLocalTime?: string;
  suggestedUtcIso?: string;
}

const SAFE_TZ_CACHE = new Map<string, string>();
const ZONED_PARTS_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const MAX_TZ_CACHE_SIZE = 512;

export function resolveSafeTimeZone(raw?: string | null): string {
  const candidate = (raw || '').trim();
  if (!candidate) return 'UTC';
  const cached = SAFE_TZ_CACHE.get(candidate);
  if (cached !== undefined) return cached;
  let resolved = 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    resolved = candidate;
  } catch {
    resolved = 'UTC';
  }
  if (SAFE_TZ_CACHE.size >= MAX_TZ_CACHE_SIZE) SAFE_TZ_CACHE.clear();
  SAFE_TZ_CACHE.set(candidate, resolved);
  return resolved;
}

export function hasExplicitTimezoneOffset(raw: string): boolean {
  return EXPLICIT_OFFSET_RE.test(raw.trim());
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function zonedPartsFormatterFor(timeZone: string): Intl.DateTimeFormat {
  let fmt = ZONED_PARTS_FORMATTERS.get(timeZone);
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
    if (ZONED_PARTS_FORMATTERS.size >= MAX_TZ_CACHE_SIZE) ZONED_PARTS_FORMATTERS.clear();
    ZONED_PARTS_FORMATTERS.set(timeZone, fmt);
  }
  return fmt;
}

function getZonedDateParts(
  utcMs: number,
  timeZone: string
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = zonedPartsFormatterFor(timeZone).formatToParts(new Date(utcMs));

  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }

  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
    second: map.second
  };
}

function formatZonedPartsLocal(p: {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const roundedSecMs = Math.floor(utcMs / 1000) * 1000;
  const p = getZonedDateParts(roundedSecMs, timeZone);
  const asUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtcMs - roundedSecMs;
}

export function resolveZonedLocalDateTime(
  raw: string,
  timeZone?: string | null,
  options?: { dstGapPolicy?: DstGapPolicy }
): ZonedLocalResolution | ZonedLocalError {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return { ok: false, reason: 'invalid_format', error: 'Invalid schedule date/time format.' };
  }

  const tz = resolveSafeTimeZone(timeZone);
  if (hasExplicitTimezoneOffset(trimmed)) {
    if (!isCalendarDate(trimmed.slice(0, 10))) {
      return { ok: false, reason: 'invalid_format', error: 'Invalid schedule date/time format.' };
    }
    const parsedMs = Date.parse(trimmed);
    if (!Number.isFinite(parsedMs)) {
      return { ok: false, reason: 'invalid_format', error: 'Invalid schedule date/time format.' };
    }
    const utcIso = new Date(parsedMs).toISOString();
    return {
      ok: true,
      utcIso,
      localIso: formatZonedPartsLocal(getZonedDateParts(parsedMs, tz)),
      shiftedFromGap: false
    };
  }

  const m = LOCAL_DATETIME_RE.exec(trimmed);
  if (!m) {
    return { ok: false, reason: 'invalid_format', error: 'Invalid schedule date/time format.' };
  }

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] ? Number(m[6]) : 0;
  const millis = m[7] ? Number(m[7].padEnd(3, '0')) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return { ok: false, reason: 'invalid_format', error: 'Invalid schedule date/time format.' };
  }

  const guessUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const verifyCalendar = new Date(guessUtcMs);
  if (
    verifyCalendar.getUTCFullYear() !== year ||
    verifyCalendar.getUTCMonth() + 1 !== month ||
    verifyCalendar.getUTCDate() !== day
  ) {
    return { ok: false, reason: 'invalid_format', error: 'Invalid schedule date/time format.' };
  }

  const offsetBefore = getTimeZoneOffsetMs(guessUtcMs - 12 * 3600 * 1000, tz);
  const offsetAfter = getTimeZoneOffsetMs(guessUtcMs + 12 * 3600 * 1000, tz);

  // Check candidate using the pre-transition offset first, then post-transition offset
  const candBeforeMs = guessUtcMs - offsetBefore;
  const partsBefore = getZonedDateParts(candBeforeMs, tz);
  const matchesTarget = (p: ReturnType<typeof getZonedDateParts>) =>
    p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;

  if (matchesTarget(partsBefore)) {
    return {
      ok: true,
      utcIso: new Date(candBeforeMs).toISOString(),
      localIso: formatZonedPartsLocal(partsBefore),
      shiftedFromGap: false
    };
  }

  const candAfterMs = guessUtcMs - offsetAfter;
  const partsAfter = getZonedDateParts(candAfterMs, tz);
  if (matchesTarget(partsAfter)) {
    return {
      ok: true,
      utcIso: new Date(candAfterMs).toISOString(),
      localIso: formatZonedPartsLocal(partsAfter),
      shiftedFromGap: false
    };
  }

  // Neither offset round-trips to the requested local clock time -> nonexistent DST spring-forward gap.
  // candBeforeMs shifts FORWARD across the skipped hour (e.g., 02:30 -> 03:30 EDT), never backward to 01:30.
  const forwardUtcIso = new Date(candBeforeMs).toISOString();
  const forwardLocalIso = formatZonedPartsLocal(partsBefore);
  const policy = options?.dstGapPolicy ?? 'shift-forward';
  if (policy === 'reject') {
    const requestedLocal = formatZonedPartsLocal({ year, month, day, hour, minute });
    return {
      ok: false,
      reason: 'nonexistent_dst_time',
      error: `${requestedLocal} does not exist in ${tz} due to a daylight-saving transition. Confirm shifting forward to ${forwardLocalIso} (dstGapPolicy: "shift-forward") or choose another time.`,
      suggestedLocalTime: forwardLocalIso,
      suggestedUtcIso: forwardUtcIso
    };
  }

  return {
    ok: true,
    utcIso: forwardUtcIso,
    localIso: forwardLocalIso,
    shiftedFromGap: true
  };
}

export function zonedLocalToUtcIso(
  raw: string,
  timeZone?: string | null,
  options?: { dstGapPolicy?: DstGapPolicy }
): string | null {
  const res = resolveZonedLocalDateTime(raw, timeZone, options);
  return res.ok ? res.utcIso : null;
}

export function utcIsoToZonedLocal(raw: string, timeZone?: string | null): string {
  const tz = resolveSafeTimeZone(timeZone);
  const utcIso = zonedLocalToUtcIso(raw, tz, { dstGapPolicy: 'shift-forward' });
  if (!utcIso) return raw.slice(0, 16);

  const ms = Date.parse(utcIso);
  return formatZonedPartsLocal(getZonedDateParts(ms, tz));
}
