import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DailyMetricPoint } from '../types.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

type Harness = Awaited<ReturnType<typeof createSyncHarness>>;
const DAY = '2026-11-20';

const row = (date: string, patch: Partial<DailyMetricPoint>): DailyMetricPoint => ({
  date,
  impressions: 0,
  reach: 0,
  followers: 0,
  interactions: 0,
  clicks: 0,
  ...patch
});

async function setDay(h: Harness, impressions: number) {
  const user = (await h.repo.getUserById(h.userId))!;
  const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
  brand.connections.instagram.connected = true;
  brand.connections.instagram.accountId = 'ig-acct';
  brand.connections.instagram.accountHandle = '@ig';
  user.workspace.metricsSeries[String(h.blogId)] = {
    instagram: [row(DAY, { impressions, reach: 40, followers: 500, followersObserved: true, clicks: 3 })]
  } as Record<string, DailyMetricPoint[]>;
  await h.repo.saveUser(user);
}

async function generate(h: Harness) {
  const rep = await h.app.inject({
    method: 'POST',
    url: '/api/v2/reports/generate',
    headers: { cookie: h.cookie },
    payload: { blogId: h.blogId, format: 'PDF', title: 'One day', dateFrom: DAY, dateTo: DAY }
  });
  expect(rep.statusCode).toBe(200);
  return rep.json().data as { id: string; summaryMetrics: { impressions: number }; dailyRows?: unknown[] };
}

async function download(h: Harness, id: string) {
  const pdf = await h.app.inject({ method: 'GET', url: `/api/v2/reports/${id}/download`, headers: { cookie: h.cookie } });
  expect(pdf.statusCode).toBe(200);
  return pdf.rawPayload.toString('latin1');
}

const dailyRow = (impressions: number) => `(${DAY}) Tj 120 0 Td (${impressions}) Tj`;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('#134 an archived report is one database state: headline and daily rows are frozen together', () => {
  it('generated at 100 impressions, day later corrected to 150: the download still shows 100 in the headline AND the daily row', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('report-134-a@example.com', 'instagram');
    await setDay(h, 100);
    const rep = await generate(h);
    expect(rep.summaryMetrics.impressions).toBe(100);
    expect(rep.dailyRows).toEqual([{ date: DAY, impressions: 100, reach: 40, followers: 500, clicks: 3 }]);

    // A later sync corrects the stored day.
    await setDay(h, 150);

    const pdfText = await download(h, rep.id);
    expect(pdfText).toContain('(100) Tj'); // headline
    expect(pdfText).toContain(dailyRow(100));
    expect(pdfText).not.toContain(dailyRow(150));
    expect(pdfText).not.toContain('(150)');

    // Report History agrees with the document and does not ship the archived rows.
    const hist = await h.app.inject({
      method: 'GET',
      url: `/api/v2/reports/history?blogId=${h.blogId}`,
      headers: { cookie: h.cookie }
    });
    const item = hist.json().data.find((r: { id: string }) => r.id === rep.id);
    expect(item.summaryMetrics.impressions).toBe(100);
    expect(item.hasArchivedBreakdown).toBe(true);
    expect(item.dailyRows).toBeUndefined();

    // A newly generated report captures the corrected state, consistently.
    const rep2 = await generate(h);
    expect(rep2.summaryMetrics.impressions).toBe(150);
    expect(await download(h, rep2.id)).toContain(dailyRow(150));
  });

  it('the archived breakdown survives a disconnect and the removal of the underlying rows', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('report-134-b@example.com', 'instagram');
    await setDay(h, 100);
    const rep = await generate(h);

    const user = (await h.repo.getUserById(h.userId))!;
    user.workspace.metricsSeries[String(h.blogId)] = {};
    user.workspace.brands.find((b) => b.blogId === h.blogId)!.connections.instagram.connected = false;
    await h.repo.saveUser(user);

    expect(await download(h, rep.id)).toContain(dailyRow(100));
  });

  it('a legacy report without archived rows omits the breakdown instead of drawing live figures next to the old headline', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('report-134-c@example.com', 'instagram');
    await setDay(h, 100);
    const rep = await generate(h);

    const user = (await h.repo.getUserById(h.userId))!;
    const stored = user.workspace.reportsHistory.find((r) => r.id === rep.id)!;
    delete stored.dailyRows; // archived before the snapshot existed
    await h.repo.saveUser(user);
    await setDay(h, 150);

    const pdfText = await download(h, rep.id);
    expect(pdfText).toContain('(100) Tj');
    expect(pdfText).toContain('Daily breakdown was not archived with this report');
    expect(pdfText).not.toContain(`(${DAY}) Tj 120 0 Td`);
    expect(pdfText).not.toContain('(150)');
  });
});
