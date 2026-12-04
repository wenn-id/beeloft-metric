import { formatDateTimeInTimeZone } from '@/utils/timezone';

export const chartColors = [
  'var(--dd-series-1, #3b82f6)',
  'var(--dd-series-2, #10b981)',
  'var(--dd-series-3, #f59e0b)',
  'var(--dd-series-4, #f43f5e)',
  'var(--dd-series-5, #8b5cf6)',
  'var(--dd-series-6, #06b6d4)',
  'var(--dd-series-7, #ec4899)'
];

export const hasNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const shortDateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export function metric(value: number | null | undefined, unit = ''): string {
  return hasNumber(value) ? numberFormat.format(value) + unit : '-';
}

export function signedPercent(value: number | null | undefined): string {
  return (hasNumber(value) && value > 0 ? '+' : '') + metric(value, '%');
}

export function compactCaption(value: string | null | undefined): string {
  const normalized = (value ?? '').replace(/\s+/g, ' ').trim();
  return normalized || 'Untitled';
}

export function httpUrl(value: string | null | undefined): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch {
    return;
  }
}

export function publicationLabel(publishedAt: string, publishedTime?: string | null, timeZone?: string): string {
  const instant = publishedTime || (publishedAt?.includes('T') ? publishedAt : null);
  if (instant && !/^\d{4}-\d{2}-\d{2}$/.test(instant) && Number.isFinite(Date.parse(instant))) {
    return formatDateTimeInTimeZone(instant, timeZone);
  }
  return publishedAt?.slice(0, 10) || '-';
}

export function publicationParts(label: string): { date: string; time: string } {
  const match = label.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}))?/);
  if (!match) return { date: label || '-', time: '' };
  const [, year, month, day, time] = match;
  const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const date = Number.isFinite(parsed.getTime()) ? shortDateFormat.format(parsed) : `${year}-${month}-${day}`;
  return { date, time: time ?? '' };
}

export interface ChartMetric {
  key: string;
  label: string;
  value: number | null | undefined;
  unit?: string;
  axis?: 'left' | 'right';
  kind?: 'bar' | 'line';
  deltaPct?: number | null;
}

export interface ChartDay {
  date: string;
  values: Record<string, number | null | undefined>;
}

export type TableValue = string | number | null | undefined;
export interface TableColumn<Row> {
  key: string;
  label: string;
  value: (row: Row) => TableValue;
  display?: (value: TableValue) => string;
  align?: 'left' | 'right';
}

export function downloadTableCsv(filename: string, rows: TableValue[][]): void {
  const csv = rows.map((row) => row.map((value) => {
    let cell = typeof value === 'string' ? value : hasNumber(value) ? String(value) : '-';
    if (typeof value === 'string' && /^(?:\s*[=+\-@]|[\t\r\n])/.test(value)) cell = "'" + cell;
    return '"' + cell.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');

  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
