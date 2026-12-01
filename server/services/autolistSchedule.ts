import { utcIsoToZonedLocal, zonedLocalToUtcIso } from './timezone.js';

const WEEKDAY_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6
};

function parseHourMinute(rule: string): { hour: number; minute: number } {
  const m = rule.match(/\b(\d{1,2}):(\d{2})\b/);
  if (!m) return { hour: 10, minute: 0 };
  const hour = Math.max(0, Math.min(23, Number(m[1])));
  const minute = Math.max(0, Math.min(59, Number(m[2])));
  return { hour, minute };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function computeNextAutoListRunIso(
  scheduleRule: string,
  timeZone = 'UTC',
  afterMs = Date.now()
): string {
  const clean = (scheduleRule || '').trim();
  const lower = clean.toLowerCase();

  // Interval cadence: "Every 15 minutes" / "Every 6 hours"
  const minMatch = lower.match(/every\s+(\d+)\s*min(?:ute)?s?\b/);
  if (minMatch) {
    const mins = Math.max(5, Math.min(1440, Number(minMatch[1]) || 60));
    return new Date(afterMs + mins * 60_000).toISOString();
  }
  const hourMatch = lower.match(/every\s+(\d+)\s*hour?s?\b/);
  if (hourMatch) {
    const hours = Math.max(1, Math.min(168, Number(hourMatch[1]) || 24));
    return new Date(afterMs + hours * 3_600_000).toISOString();
  }

  const { hour, minute } = parseHourMinute(clean);
  const hhmm = `${pad2(hour)}:${pad2(minute)}`;

  // Check if a specific weekday is mentioned (e.g. "Every Wednesday at 10:00")
  let targetWeekday: number | null = null;
  for (const [token, dayIdx] of Object.entries(WEEKDAY_MAP)) {
    const re = new RegExp(`\\b${token}\\b`, 'i');
    if (re.test(lower)) {
      targetWeekday = dayIdx;
      break;
    }
  }

  // Scan up to 8 days ahead in brand local calendar to find the first matching slot strictly after afterMs
  for (let dayOffset = 0; dayOffset <= 8; dayOffset += 1) {
    const probeIso = new Date(afterMs + dayOffset * 86_400_000).toISOString();
    const localProbe = utcIsoToZonedLocal(probeIso, timeZone);
    const localDate = localProbe.slice(0, 10);
    const candidateUtcIso = zonedLocalToUtcIso(`${localDate}T${hhmm}`, timeZone);
    if (!candidateUtcIso) continue;
    const candidateMs = Date.parse(candidateUtcIso);
    if (!Number.isFinite(candidateMs) || candidateMs <= afterMs) continue;

    if (targetWeekday !== null) {
      const localDayDate = new Date(`${localDate}T12:00:00.000Z`);
      if (localDayDate.getUTCDay() !== targetWeekday) continue;
    }
    return candidateUtcIso;
  }

  return new Date(afterMs + 24 * 3_600_000).toISOString();
}
