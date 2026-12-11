import { describe, expect, it } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { PlatformRepository } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

const REPOS = [
  ['memory', () => new MemoryPlatformRepository() as PlatformRepository],
  ['D1', () => new D1PlatformRepository(createSqliteD1Adapter().db) as PlatformRepository]
] as const;

async function ctx(email: string, repo: PlatformRepository) {
  const app = await buildApp(repo);
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Audit Owner', password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const cookie = extractCookie(res.headers['set-cookie']);
  const blogId = Number(res.json().primaryBlogId);
  const status = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
  const userId = Number(status.json().userId);
  const add = (payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/v2/evolution/competitors', headers: { cookie }, payload: { blogId, ...payload } });
  const list = async () =>
    (await app.inject({ method: 'GET', url: `/api/v2/evolution/competitors?blogId=${blogId}`, headers: { cookie } })).json()
      .data as Array<Record<string, unknown>>;
  return { app, repo, cookie, blogId, userId, add, list };
}

describe('Analytics audit #26 (#139): a tracked competitor is pending until real observations exist', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`handle + network alone (what the UI submits) shows no figures, not 0 / 0 / 0 / 0% (${label})`, async () => {
      // Real profile: 1,000 followers, 4 posts in 30 days, 20 likes per post, 2% engagement.
      const c = await ctx(`a139-pending-${label.toLowerCase()}@example.com`, makeRepo());
      const created = await c.add({ network: 'instagram', handle: 'rival' });
      expect(created.statusCode).toBe(200);

      const [row] = await c.list();
      expect(row.handle).toBe('@rival');
      expect(row.followers).toBeNull();
      expect(row.postsCount).toBeNull();
      expect(row.likesPerPost).toBeNull();
      expect(row.engagementRate).toBeNull();
      expect(row.status).toBe('pending');
      expect(row.source).toBeNull();
      expect(row.asOf).toBeNull();
      expect(row.windowDays).toBeNull();
    });

    it(`explicit manual values keep their source, as-of date and window, and a true zero stays zero (${label})`, async () => {
      const c = await ctx(`a139-manual-${label.toLowerCase()}@example.com`, makeRepo());
      const created = await c.add({
        network: 'instagram',
        handle: '@rival',
        followers: 1000,
        postsCount: 4,
        likesPerPost: 20,
        engagementRate: 2,
        asOf: '2026-11-30',
        windowDays: 30
      });
      expect(created.statusCode).toBe(200);
      // A profile that really published nothing: 0 posts is an observation, likes per post is unknown.
      const quiet = await c.add({ network: 'tiktok', handle: 'quiet', followers: 250, postsCount: 0 });
      expect(quiet.statusCode).toBe(200);

      const rows = await c.list();
      const rival = rows.find((r) => r.handle === '@rival')!;
      expect(rival).toMatchObject({
        followers: 1000,
        postsCount: 4,
        likesPerPost: 20,
        engagementRate: 2,
        status: 'manual',
        source: 'manual',
        asOf: '2026-11-30',
        windowDays: 30
      });
      const q = rows.find((r) => r.handle === '@quiet')!;
      expect(q.followers).toBe(250);
      expect(q.postsCount).toBe(0);
      expect(q.likesPerPost).toBeNull();
      expect(q.engagementRate).toBeNull();
      expect(q.status).toBe('manual');
      expect(q.asOf).toBe(new Date().toISOString().slice(0, 10));
      expect(q.windowDays).toBe(30);
    });

    it(`rows stored before the fix: substituted zeros read as not measured, typed-in values stay manual with unknown date (${label})`, async () => {
      const c = await ctx(`a139-legacy-${label.toLowerCase()}@example.com`, makeRepo());
      const owner = (await c.repo.getUserById(c.userId))!;
      owner.workspace.competitors.push(
        { id: 'comp_old1', blogId: c.blogId, network: 'instagram', handle: '@old', name: '@old', followers: 0, postsCount: 0, likesPerPost: 0, engagementRate: 0 },
        { id: 'comp_old2', blogId: c.blogId, network: 'youtube', handle: '@typed', name: '@typed', followers: 5000, postsCount: 0, likesPerPost: 0, engagementRate: 1.5 }
      );
      await c.repo.saveUser(owner);

      const rows = await c.list();
      expect(rows.find((r) => r.id === 'comp_old1')).toMatchObject({
        followers: null,
        postsCount: null,
        likesPerPost: null,
        engagementRate: null,
        status: 'pending'
      });
      expect(rows.find((r) => r.id === 'comp_old2')).toMatchObject({
        followers: 5000,
        postsCount: null,
        likesPerPost: null,
        engagementRate: 1.5,
        status: 'manual',
        source: 'manual',
        asOf: null,
        windowDays: null
      });
      // Reading does not rewrite the stored rows.
      const stored = (await c.repo.getUserById(c.userId))!.workspace.competitors.find((x) => x.id === 'comp_old1')!;
      expect(stored.followers).toBe(0);
    });
  }

  it('rejects negative or non-numeric metrics instead of storing a zero', async () => {
    const c = await ctx('a139-invalid@example.com', new MemoryPlatformRepository());
    expect((await c.add({ handle: 'x', followers: -5 })).statusCode).toBe(400);
    expect((await c.add({ handle: 'x', engagementRate: 'lots' })).statusCode).toBe(400);
    expect((await c.add({ handle: 'x', followers: 10, asOf: '2999-01-01' })).statusCode).toBe(400);
    expect(await c.list()).toHaveLength(0);
  });
});
