const EXPLICIT_OFFSET_RE = /([zZ]|[+-]\d{2}:?\d{2})$/;
const LOCAL_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

export function resolveSafeTimeZone(raw?: string | null): string {
  const candidate = (raw || '').trim();
  if (!candidate) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return 'UTC';
  }
}

export function hasExplicitTimezoneOffset(raw: string): boolean {
  return EXPLICIT_OFFSET_RE.test(raw.trim());
}

function getZonedDateParts(
  utcMs: number,
  timeZone: string
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date(utcMs));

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

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const roundedSecMs = Math.floor(utcMs / 1000) * 1000;
  const p = getZonedDateParts(roundedSecMs, timeZone);
  const asUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtcMs - roundedSecMs;
}

export function zonedLocalToUtcIso(raw: string, timeZone?: string | null): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;

  if (hasExplicitTimezoneOffset(trimmed)) {
    const parsedMs = Date.parse(trimmed);
    return Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : null;
  }

  const m = LOCAL_DATETIME_RE.exec(trimmed);
  if (!m) return null;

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
    return null;
  }

  const guessUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const verifyCalendar = new Date(guessUtcMs);
  if (
    verifyCalendar.getUTCFullYear() !== year ||
    verifyCalendar.getUTCMonth() + 1 !== month ||
    verifyCalendar.getUTCDate() !== day
  ) {
    return null;
  }

  const tz = resolveSafeTimeZone(timeZone);
  const offset1 = getTimeZoneOffsetMs(guessUtcMs, tz);
  let targetUtcMs = guessUtcMs - offset1;
  const offset2 = getTimeZoneOffsetMs(targetUtcMs, tz);
  if (offset2 !== offset1) {
    targetUtcMs = guessUtcMs - offset2;
  }
  return new Date(targetUtcMs).toISOString();
}

export function utcIsoToZonedLocal(raw: string, timeZone?: string | null): string {
  const tz = resolveSafeTimeZone(timeZone);
  const utcIso = zonedLocalToUtcIso(raw, tz);
  if (!utcIso) return raw.slice(0, 16);

  const ms = Date.parse(utcIso);
  const p = getZonedDateParts(ms, tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}
