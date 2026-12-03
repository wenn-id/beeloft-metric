import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultReportRange } from '../../src/utils/reportRange.js';
import { MAX_REPORTING_DAYS, resolveReportingInterval } from '../services/reportingInterval.js';
import { setToday } from './auditSyncHarness.js';
import { REPOS, createBrandHarness, kpiOf } from './audit7Batch7Harness.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const TODAY = '2026-12-03T05:00:00.000Z';

describe('Analytics audit #32 (#145): one interval parser for summary, CSV and reports', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`days=60 means the same 60 days everywhere: summary 160 = CSV 160, not 100 vs 160 (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a145-days-${label.toLowerCase()}@example.com`, makeRepo());
      await h.seedDaily('instagram', [
        { date: '2026-12-02', impressions: 100 },
        { date: '2026-10-24', impressions: 60 } // 40 days ago
      ]);

      const summary = await h.summary('network=brandSummary&days=60');
      expect(summary.statusCode).toBe(200);
      const data = summary.json().data;
      expect(kpiOf(data, 'impressions').value).toBe(160);
      expect(data.interval).toEqual({ dateFrom: '2026-10-05', dateTo: '2026-12-03', days: 60 });
      expect(data.periodLabel).toBe('Last 60 days');

      const csv = await h.csv('network=brandSummary&days=60');
      expect(csv.res.statusCode).toBe(200);
      expect(csv.rows.reduce((sum, c) => sum + Number(c[3] || 0), 0)).toBe(160);
      // Same date domain as the chart.
      expect(csv.rows.map((c) => c[0])).toEqual(data.series.map((p: { date: string }) => p.date));
      expect(csv.rows).toHaveLength(60);
    });

    it(`the default is 30 inclusive days (today-29) in the summary, the CSV, the report and the dialog (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a145-default-${label.toLowerCase()}@example.com`, makeRepo());
      await h.seedDaily('instagram', [
        { date: '2026-11-04', impressions: 7 }, // today - 29: first day of a 30-day window
        { date: '2026-11-03', impressions: 1000 } // today - 30: outside it
      ]);

      const data = (await h.summary('network=brandSummary')).json().data;
      expect(data.interval).toEqual({ dateFrom: '2026-11-04', dateTo: '2026-12-03', days: 30 });
      expect(kpiOf(data, 'impressions').value).toBe(7);

      const csv = await h.csv('network=brandSummary');
      expect(csv.rows).toHaveLength(30);
      expect(csv.rows[0][0]).toBe('2026-11-04');

      const report = await h.post('/api/v2/reports/generate', { blogId: h.blogId, format: 'PDF', title: 'Default window' });
      expect(report.statusCode).toBe(200);
      expect(report.json().data.dateFrom).toBe('2026-11-04');
      expect(report.json().data.dateTo).toBe('2026-12-03');
      expect(report.json().data.summaryMetrics.impressions).toBe(7);

      // The Reporting dialog pre-fills the same 30 days (it used to pre-fill 31: today - 30).
      expect(defaultReportRange('2026-12-03')).toEqual({ dateFrom: '2026-11-04', dateTo: '2026-12-03' });
      const dialog = await h.post('/api/v2/reports/generate', {
        blogId: h.blogId,
        format: 'PDF',
        title: 'Dialog window',
        ...defaultReportRange('2026-12-03')
      });
      expect(dialog.json().data.summaryMetrics.impressions).toBe(7);
    });

    it(`a reversed or impossible interval is rejected with 400 and no READY zero report is archived (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a145-invalid-${label.toLowerCase()}@example.com`, makeRepo());
      await h.seedDaily('instagram', [{ date: '2026-12-02', impressions: 100 }]);

      const reversed = { dateFrom: '2026-12-03', dateTo: '2026-11-01' };
      const report = await h.post('/api/v2/reports/generate', { blogId: h.blogId, format: 'PDF', title: 'Reversed', ...reversed });
      expect(report.statusCode).toBe(400);
      expect(report.json().error).toMatch(/dateFrom must not be after dateTo/);
      expect((await h.workspace()).reportsHistory.filter((r) => r.blogId === h.blogId)).toHaveLength(0);

      const q = 'network=brandSummary&dateFrom=2026-12-03&dateTo=2026-11-01';
      expect((await h.summary(q)).statusCode).toBe(400);
      expect((await h.csv(q)).res.statusCode).toBe(400);

      // Not a calendar day, half a range, and day counts outside the explicit bounds.
      for (const bad of [
        'dateFrom=2026-02-30&dateTo=2026-03-05',
        'dateFrom=2026-11-01',
        'dateTo=2026-11-01',
        'dateFrom=01/11/2026&dateTo=2026-11-05',
        'days=0',
        'days=abc',
        'days=7.5',
        `days=${MAX_REPORTING_DAYS + 1}`
      ]) {
        expect((await h.summary(`network=brandSummary&${bad}`)).statusCode, bad).toBe(400);
        expect((await h.csv(`network=brandSummary&${bad}`)).res.statusCode, bad).toBe(400);
      }
      const impossible = await h.post('/api/v2/reports/generate', {
        blogId: h.blogId,
        format: 'PDF',
        title: 'Impossible',
        dateFrom: '2026-02-30',
        dateTo: '2026-03-05'
      });
      expect(impossible.statusCode).toBe(400);
    });

    it(`a 400-day range is refused by the explicit maximum instead of silently stopping at day 366 (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a145-max-${label.toLowerCase()}@example.com`, makeRepo());
      await h.seedDaily('instagram', [{ date: '2026-12-02', impressions: 100 }]);

      // 2025-10-30 .. 2026-12-03 = 400 days.
      const tooLong = await h.summary('network=brandSummary&dateFrom=2025-10-30&dateTo=2026-12-03');
      expect(tooLong.statusCode).toBe(400);
      expect(tooLong.json().error).toBe('The date range covers 400 days; the maximum is 366 days.');
      expect((await h.csv('network=brandSummary&dateFrom=2025-10-30&dateTo=2026-12-03')).res.statusCode).toBe(400);
      const report = await h.post('/api/v2/reports/generate', {
        blogId: h.blogId,
        format: 'PDF',
        title: 'Too long',
        dateFrom: '2025-10-30',
        dateTo: '2026-12-03'
      });
      expect(report.statusCode).toBe(400);

      // The longest accepted range is returned whole, last day included.
      const longest = (await h.summary('network=brandSummary&dateFrom=2025-12-03&dateTo=2026-12-03')).json().data;
      expect(longest.series).toHaveLength(366);
      expect(longest.series[365].date).toBe('2026-12-03');
      expect(kpiOf(longest, 'impressions').value).toBe(100);
    });

    it(`three days with only the middle one measured are null, N, null in the chart and three rows in the CSV (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a145-coverage-${label.toLowerCase()}@example.com`, makeRepo());
      await h.seedDaily('instagram', [{ date: '2026-11-11', impressions: 250, reach: 90, interactions: 4, clicks: 2 }]);

      const q = 'network=brandSummary&dateFrom=2026-11-10&dateTo=2026-11-12';
      const data = (await h.summary(q)).json().data;
      expect(
        data.series.map((p: { date: string; impressions: number | null; measured: boolean }) => [p.date, p.impressions, p.measured])
      ).toEqual([
        ['2026-11-10', null, false],
        ['2026-11-11', 250, true],
        ['2026-11-12', null, false]
      ]);
      expect(data.series[0]).toMatchObject({ reach: null, interactions: null, clicks: null });
      expect(data.dayCoverage).toEqual({ days: 3, measuredDays: 1, unmeasuredDays: 2 });
      expect(kpiOf(data, 'impressions').value).toBe(250);

      const csv = await h.csv(q);
      expect(csv.rows.map((c) => [c[0], c[3], c[4], c[6], c[7]])).toEqual([
        ['2026-11-10', '', '', '', ''],
        ['2026-11-11', '250', '90', '4', '2'],
        ['2026-11-12', '', '', '', '']
      ]);

      // A single-channel export (one block per account) covers the same three dates.
      const channel = await h.csv(`network=instagram&dateFrom=2026-11-10&dateTo=2026-11-12`);
      expect(channel.rows.map((c) => [c[0], c[3]])).toEqual([
        ['2026-11-10', ''],
        ['2026-11-11', '250'],
        ['2026-11-12', '']
      ]);
    });
  }

  it('the parser itself: inclusive rolling window, previous period, calendar validation', () => {
    const nowMs = Date.parse(TODAY);
    expect(resolveReportingInterval({ nowMs, timeZone: 'UTC' })).toEqual({
      ok: true,
      dateFrom: '2026-11-04',
      dateTo: '2026-12-03',
      days: 30,
      prevDateFrom: '2026-10-05',
      prevDateTo: '2026-11-03',
      custom: false
    });
    // "Today" is the brand's calendar day: 05:00 UTC on 3 Dec is still 2 Dec in Los Angeles.
    expect(resolveReportingInterval({ nowMs, timeZone: 'America/Los_Angeles', days: '7' })).toMatchObject({
      dateFrom: '2026-11-26',
      dateTo: '2026-12-02',
      days: 7
    });
    expect(resolveReportingInterval({ dateFrom: '2026-11-10', dateTo: '2026-11-12' })).toMatchObject({
      ok: true,
      days: 3,
      prevDateFrom: '2026-11-07',
      prevDateTo: '2026-11-09',
      custom: true
    });
    expect(resolveReportingInterval({ dateFrom: '2026-02-29', dateTo: '2026-03-01' }).ok).toBe(false);
    expect(resolveReportingInterval({ dateFrom: '2024-02-29', dateTo: '2024-03-01' }).ok).toBe(true);
  });
});
