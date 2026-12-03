/**
 * Default dates of the report dialog: the last 30 days inclusive of today (today - 29), the same
 * 30 calendar days the Evolution view and the server use for "last 30 days".
 */
export const DEFAULT_REPORT_DAYS = 30;

export function defaultReportRange(today: string, days = DEFAULT_REPORT_DAYS): { dateFrom: string; dateTo: string } {
  const dateFrom = new Date(Date.parse(`${today}T00:00:00.000Z`) - (days - 1) * 86400000).toISOString().slice(0, 10);
  return { dateFrom, dateTo: today };
}
