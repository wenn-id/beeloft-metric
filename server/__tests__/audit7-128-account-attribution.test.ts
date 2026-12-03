import { afterEach, describe, expect, it, vi } from 'vitest';
import { upsertDailyPoint } from '../services/socialTransport.js';
import { beginMetricAccount } from '../services/metricAccounts.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

type Harness = Awaited<ReturnType<typeof createSyncHarness>>;

/** Connects a provider account the way both connect flows do, then lets the test write its rows. */
async function connectAccount(h: Harness, accountId: string, handle: string, write: (ws: Awaited<ReturnType<Harness['workspace']>>) => void) {
  const user = (await h.repo.getUserById(h.userId))!;
  const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
  const conn = brand.connections.instagram;
  beginMetricAccount(user.workspace, brand, 'instagram', accountId, handle, new Date().toISOString());
  conn.connected = true;
  conn.verified = true;
  conn.accountId = accountId;
  conn.accountHandle = handle;
  write(user.workspace);
  await h.repo.saveUser(user);
}

async function disconnect(h: Harness) {
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v2/settings/brands/connections/instagram/toggle',
    headers: { cookie: h.cookie },
    payload: { blogId: h.blogId, connect: false }
  });
  expect(res.statusCode).toBe(200);
}

async function novemberCsv(h: Harness, network: string, accountId?: string) {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v2/evolution/export.csv?blogId=${h.blogId}&network=${network}&dateFrom=2026-11-01&dateTo=2026-11-30${accountId ? `&accountId=${accountId}` : ''}`,
    headers: { cookie: h.cookie }
  });
  expect(res.statusCode).toBe(200);
  // Since #145 the export lists every day of the interval; days nobody measured have empty metric
  // cells. This file asserts on the measured rows only.
  const lines = res.body
    .trim()
    .split('\r\n')
    .slice(1)
    .map((l) => l.split(','))
    .filter((c) => c[3] !== '');
  return lines.map((c) => ({ date: c[0], impressions: Number(c[3]), account: (c[8] ?? '').replace(/^'/, '') }));
  // (a leading apostrophe is the export's spreadsheet-formula guard for handles starting with @)
}

async function novemberSummary(h: Harness, network: string) {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=${network}&dateFrom=2026-11-01&dateTo=2026-11-30`,
    headers: { cookie: h.cookie }
  });
  expect(res.statusCode).toBe(200);
  return res.json().data as {
    connected: boolean;
    connectionActive?: boolean;
    kpis: Array<{ id: string; value: unknown }>;
    accounts?: Array<{ accountId: string; handle: string | null; current: boolean; ambiguous: boolean }>;
    analyticsNotice?: string | null;
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('#128 history is keyed by provider account, not by the account connected today', () => {
  it('keeps 500 November impressions in the brand CSV after the account is disconnected in December', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('acct-128-a@example.com', 'instagram');
    await connectAccount(h, 'ig-old', '@old_account', (ws) => {
      upsertDailyPoint(ws, h.blogId, 'instagram', '2026-11-10', { impressions: 500 });
    });
    expect((await novemberCsv(h, 'brandSummary')).reduce((s, r) => s + r.impressions, 0)).toBe(500);

    await disconnect(h);

    const after = await novemberCsv(h, 'brandSummary');
    expect(after.reduce((s, r) => s + r.impressions, 0)).toBe(500);
    const net = await novemberSummary(h, 'instagram');
    expect(net.connected).toBe(true);
    expect(net.connectionActive).toBe(false);
    expect(net.kpis.find((k) => k.id === 'impressions')?.value).toBe(500);
    expect(net.accounts).toEqual([
      expect.objectContaining({ accountId: 'ig-old', handle: '@old_account', current: false, ambiguous: false })
    ]);
    expect(net.analyticsNotice).toContain('@old_account');
  });

  it('never reports the former account under the new handle: 500 and 20 stay two accounts', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('acct-128-b@example.com', 'instagram');
    await connectAccount(h, 'ig-old', '@old_account', (ws) => {
      upsertDailyPoint(ws, h.blogId, 'instagram', '2026-11-10', { impressions: 500 });
    });
    await disconnect(h);
    await connectAccount(h, 'ig-new', '@new_account', (ws) => {
      upsertDailyPoint(ws, h.blogId, 'instagram', '2026-11-12', { impressions: 20 });
    });

    const rows = await novemberCsv(h, 'instagram');
    expect(rows).toEqual([
      { date: '2026-11-10', impressions: 500, account: '@old_account' },
      { date: '2026-11-12', impressions: 20, account: '@new_account' }
    ]);
    expect(await novemberCsv(h, 'instagram', 'ig-new')).toEqual([
      { date: '2026-11-12', impressions: 20, account: '@new_account' }
    ]);
    const filtered = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=instagram&dateFrom=2026-11-01&dateTo=2026-11-30&accountId=ig-new`,
      headers: { cookie: h.cookie }
    });
    expect(filtered.json().data.kpis.find((k: { id: string }) => k.id === 'impressions').value).toBe(20);
  });

  it('a same-date write by the new account does not overwrite the former account', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('acct-128-c@example.com', 'instagram');
    await connectAccount(h, 'ig-old', '@old_account', (ws) => {
      upsertDailyPoint(ws, h.blogId, 'instagram', '2026-11-10', { impressions: 500 });
    });
    await connectAccount(h, 'ig-new', '@new_account', (ws) => {
      upsertDailyPoint(ws, h.blogId, 'instagram', '2026-11-10', { impressions: 20 });
    });
    const stored = (await h.series()).filter((r) => r.date === '2026-11-10');
    expect(stored.map((r) => [r.accountId, r.impressions]).sort()).toEqual([
      ['ig-new', 20],
      ['ig-old', 500]
    ]);
    expect(await novemberCsv(h, 'instagram', 'ig-old')).toEqual([
      { date: '2026-11-10', impressions: 500, account: '@old_account' }
    ]);
  });

  it('attributes legacy rows of a still-connected account to it, and marks rows of an already-cleared account ambiguous', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('acct-128-d@example.com', 'instagram');
    // Legacy state A: connected, rows without attribution -> unambiguous.
    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.connections.instagram.connected = true;
    brand.connections.instagram.accountId = 'ig-legacy';
    brand.connections.instagram.accountHandle = '@legacy';
    user.workspace.metricsSeries[String(h.blogId)] = {
      instagram: [{ date: '2026-11-05', impressions: 70, reach: 0, followers: 0, interactions: 0, clicks: 0 }]
    };
    await h.repo.saveUser(user);
    await disconnect(h);
    expect((await h.series())[0].accountId).toBe('ig-legacy');

    // Legacy state B: metadata already cleared before attribution existed -> ambiguous, still reported.
    const h2 = await createSyncHarness('acct-128-e@example.com', 'instagram');
    const user2 = (await h2.repo.getUserById(h2.userId))!;
    user2.workspace.metricsSeries[String(h2.blogId)] = {
      instagram: [{ date: '2026-11-05', impressions: 70, reach: 0, followers: 0, interactions: 0, clicks: 0 }]
    };
    await h2.repo.saveUser(user2);
    await connectAccount(h2, 'ig-new', '@new_account', (ws) => {
      upsertDailyPoint(ws, h2.blogId, 'instagram', '2026-11-05', { impressions: 9 });
    });
    const rows = await novemberCsv(h2, 'instagram');
    expect(rows).toEqual([
      { date: '2026-11-05', impressions: 9, account: '@new_account' },
      { date: '2026-11-05', impressions: 70, account: 'unattributed (before account tracking)' }
    ]);
    const net = await novemberSummary(h2, 'instagram');
    expect(net.accounts?.find((a) => a.ambiguous)?.accountId).toBe('unattributed');
  });
});
