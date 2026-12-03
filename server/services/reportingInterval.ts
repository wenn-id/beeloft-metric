import { localDateOf, shiftIsoDate } from './reportingDay.js';

/**
 * One interval parser for every analytics read (Evolution summary, CSV export, report generation).
 *
 * - A rolling window of N days is inclusive of today: `dateFrom = today - (N - 1)`. The default is
 *   30 days, so "last 30 days" always means the same 30 calendar days on every surface.
 * - A custom interval needs both ends, each a real calendar date, in order, and no longer than the
 *   explicit maximum. Anything else is rejected, never silently replaced by another window.
 */
export const DEFAULT_REPORTING_DAYS = 30;
/** Longest interval any analytics read accepts, in inclusive calendar days (a leap year). */
export const MAX_REPORTING_DAYS = 366;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a `YYYY-MM-DD` string that names a day that exists (2026-02-30 does not). */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** Inclusive number of calendar days between two valid dates (`to >= from`). */
export function inclusiveDayCount(dateFrom: string, dateTo: string): number {
  return Math.round((Date.parse(`${dateTo}T00:00:00.000Z`) - Date.parse(`${dateFrom}T00:00:00.000Z`)) / 86400000) + 1;
}

export type ReportingInterval =
  | {
      ok: true;
      dateFrom: string;
      dateTo: string;
      /** Inclusive calendar days of the interval. */
      days: number;
      /** The interval of the same length that ends the day before `dateFrom`. */
      prevDateFrom: string;
      prevDateTo: string;
      /** True when the caller named both dates; false for a rolling "last N days" window. */
      custom: boolean;
    }
  | { ok: false; error: string };

function present(value: unknown): boolean {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

export function resolveReportingInterval(params: {
  days?: unknown;
  dateFrom?: unknown;
  dateTo?: unknown;
  nowMs?: number;
  /** Reporting timezone of the brand: "today" is its current calendar day. */
  timeZone?: string | null;
}): ReportingInterval {
  const hasFrom = present(params.dateFrom);
  const hasTo = present(params.dateTo);
  let dateFrom: string;
  let dateTo: string;
  let days: number;
  const custom = hasFrom || hasTo;

  if (custom) {
    if (!hasFrom || !hasTo) {
      return { ok: false, error: 'Both dateFrom and dateTo are required for a custom date range.' };
    }
    const from = String(params.dateFrom).trim();
    const to = String(params.dateTo).trim();
    if (!isCalendarDate(from) || !isCalendarDate(to)) {
      return { ok: false, error: 'dateFrom and dateTo must be valid calendar dates in YYYY-MM-DD format.' };
    }
    if (from > to) {
      return { ok: false, error: 'dateFrom must not be after dateTo.' };
    }
    days = inclusiveDayCount(from, to);
    if (days > MAX_REPORTING_DAYS) {
      return { ok: false, error: `The date range covers ${days} days; the maximum is ${MAX_REPORTING_DAYS} days.` };
    }
    dateFrom = from;
    dateTo = to;
  } else {
    if (present(params.days)) {
      const n = Number(String(params.days).trim());
      if (!Number.isInteger(n) || n < 1 || n > MAX_REPORTING_DAYS) {
        return { ok: false, error: `days must be a whole number between 1 and ${MAX_REPORTING_DAYS}.` };
      }
      days = n;
    } else {
      days = DEFAULT_REPORTING_DAYS;
    }
    dateTo = localDateOf(params.nowMs ?? Date.now(), params.timeZone);
    dateFrom = shiftIsoDate(dateTo, -(days - 1));
  }

  return {
    ok: true,
    dateFrom,
    dateTo,
    days,
    prevDateFrom: shiftIsoDate(dateFrom, -days),
    prevDateTo: shiftIsoDate(dateFrom, -1),
    custom
  };
}
