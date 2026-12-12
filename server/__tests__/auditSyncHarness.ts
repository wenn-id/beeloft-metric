import { expect, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { syncSingleChannel } from '../services/socialSync.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import type { NetworkKey } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

export type FixtureHandler = (url: string, init?: RequestInit) => unknown | undefined;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Freezes only the wall clock (timers stay real so request timeouts keep working). */
export function setToday(isoInstant: string): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(isoInstant));
}

export async function createSyncHarness(email: string, network: NetworkKey, credPatch: Record<string, unknown> = {}) {
  const { db } = createSqliteD1Adapter();
  const repo = new D1PlatformRepository(db);
  const app = await buildApp(repo);
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Audit Owner', password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const cookie = extractCookie(res.headers['set-cookie']);
  const status = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
  const userId = Number(status.json().userId);
  const blogId = Number(res.json().primaryBlogId);
  const cred = {
    blogId,
    userId,
    network,
    accessToken: 'FIXTURE_TOKEN',
    refreshToken: null,
    expiresAt: null,
    accountId: 'acct-1',
    accountHandle: '@fixture',
    updatedAt: new Date().toISOString(),
    ...credPatch
  };
  await repo.saveOAuthCredential(cred);

  const seenUrls: string[] = [];
  let handler: FixtureHandler = () => undefined;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    seenUrls.push(url);
    const body = handler(url, init);
    if (body === undefined) return jsonResponse({ error: { message: `Unexpected URL: ${url}` } }, 400);
    return body instanceof Response ? body : jsonResponse(body);
  });

  /** Runs one provider sync and persists the workspace through the real repository (round-trip). */
  async function sync(fixtures: FixtureHandler): Promise<string | null> {
    handler = fixtures;
    const userRow = (await repo.getUserById(userId))!;
    const brand = userRow.workspace.brands.find((b) => b.blogId === blogId)!;
    brand.connections[network].connected = true;
    brand.connections[network].verified = true;
    const note = await syncSingleChannel({ repo, workspace: userRow.workspace, brand, network, cred });
    await repo.saveUser(userRow);
    return note;
  }

  async function workspace() {
    return (await repo.getUserById(userId))!.workspace;
  }

  async function series() {
    return (await workspace()).metricsSeries[String(blogId)]?.[network] ?? [];
  }

  async function snapshot() {
    return (await workspace()).metricSnapshots?.[String(blogId)]?.[network];
  }

  async function posts() {
    return (await workspace()).topPosts.filter((p) => p.blogId === blogId && p.network === network);
  }

  async function summary(days = 30) {
    const r = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${blogId}&network=${network}&days=${days}`,
      headers: { cookie }
    });
    expect(r.statusCode).toBe(200);
    return r.json().data as {
      kpis: Array<{ id: string; value: unknown }>;
      topPosts: Array<Record<string, unknown>>;
    };
  }

  async function kpi(id: string, days = 30) {
    return (await summary(days)).kpis.find((k) => k.id === id)?.value;
  }

  return { app, repo, userId, blogId, cookie, cred, seenUrls, sync, workspace, series, snapshot, posts, summary, kpi };
}

export function sumField(
  rows: Array<{ impressions: number; reach: number; interactions: number; clicks: number; invalid?: string[] }>,
  field: 'impressions' | 'reach' | 'interactions' | 'clicks'
): number {
  return rows.reduce((s, r) => s + (r.invalid?.includes(field) ? 0 : r[field]), 0);
}
