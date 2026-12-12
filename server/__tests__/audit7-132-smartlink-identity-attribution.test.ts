import { describe, expect, it } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { PlatformRepository } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

async function ctx(email: string, repo: PlatformRepository = new MemoryPlatformRepository()) {
  const app = await buildApp(repo);
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Audit Owner', password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const cookie = extractCookie(res.headers['set-cookie']);
  const blogId = Number(res.json().primaryBlogId);
  const slug = `shop-${blogId}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await app.inject({
    method: 'POST',
    url: '/api/v2/smart-links/links',
    headers: { cookie },
    payload: { blogId, title: 'Shop', slug }
  });
  expect(created.statusCode).toBe(200);
  const linkId = created.json().data.id;
  const put = await app.inject({
    method: 'PUT',
    url: `/api/v2/smart-links/links/${linkId}`,
    headers: { cookie },
    payload: { buttons: [{ id: 'btn-a', label: 'Store', url: 'https://example.com/', active: true }] }
  });
  expect(put.statusCode).toBe(200);
  const events = async () =>
    (await repo.listWebEventsSince(blogId, '2000-01-01T00:00:00.000Z')).filter(
      (e) => e.eventName === 'smartlink_view' || e.eventType === 'smartlink_click'
    );
  const realtime = () =>
    repo.aggregateRealtimeWebEvents(
      blogId,
      new Date(Date.now() - 30 * 60000).toISOString(),
      new Date(Date.now() - 5 * 60000).toISOString()
    );
  return { app, repo, blogId, slug, events, realtime };
}

const bm = (issuedAt: number, visitor: string) => `_bm=BM1$t${issuedAt}$u0$p1$v${visitor}$l${issuedAt}`;

describe('Analytics audit #19 (#132): SmartLink visitor identity and landing attribution', () => {
  it('counts one person when the _bm cookie is reissued one second later with the same visitor id', async () => {
    const c = await ctx('a132-reissue@example.com');
    await c.app.inject({ method: 'GET', url: `/api/v2/public/smart-links/${c.slug}`, headers: { cookie: bm(1764600000, 'vis-stable') } });
    await c.app.inject({ method: 'GET', url: `/api/v2/public/smart-links/${c.slug}`, headers: { cookie: bm(1764600001, 'vis-stable') } });

    const evs = await c.events();
    expect(evs).toHaveLength(2);
    expect(new Set(evs.map((e) => e.visitorId))).toEqual(new Set(['vis-stable']));
    expect((await c.realtime()).activeVisitors).toBe(1);
  });

  it('gives a cookieless view and its click one visitor and one session', async () => {
    const c = await ctx('a132-nocookie@example.com');
    const view = await c.app.inject({ method: 'GET', url: `/api/v2/public/smart-links/${c.slug}` });
    expect(view.statusCode).toBe(200);
    const tracking = view.json().tracking;
    expect(typeof tracking.visitorId).toBe('string');
    expect(typeof tracking.sessionId).toBe('string');

    const click = await c.app.inject({
      method: 'POST',
      url: `/api/v2/public/smart-links/${c.slug}/click`,
      payload: { buttonId: 'btn-a', visitorId: tracking.visitorId, sessionId: tracking.sessionId }
    });
    expect(click.statusCode).toBe(200);

    const evs = await c.events();
    expect(evs).toHaveLength(2); // raw event write count unchanged: one per view, one per click
    expect(new Set(evs.map((e) => e.visitorId)).size).toBe(1);
    expect(new Set(evs.map((e) => e.sessionId)).size).toBe(1);
    expect((await c.realtime()).activeVisitors).toBe(1);
  });

  it('reuses the visitor id the page already holds instead of minting a new one', async () => {
    const c = await ctx('a132-stored@example.com');
    const view = await c.app.inject({
      method: 'GET',
      url: `/api/v2/public/smart-links/${c.slug}?visitorId=vis-local-1&sessionId=ses-local-1`
    });
    expect(view.json().tracking).toEqual({ visitorId: 'vis-local-1', sessionId: 'ses-local-1' });
    const evs = await c.events();
    expect(evs[0]).toMatchObject({ visitorId: 'vis-local-1', sessionId: 'ses-local-1' });
  });

  for (const [label, makeRepo] of [
    ['memory', () => new MemoryPlatformRepository() as PlatformRepository],
    ['D1', () => new D1PlatformRepository(createSqliteD1Adapter().db) as PlatformRepository]
  ] as const) {
    it(`attributes /bio/shop?utm_source=newsletter to newsletter, not Direct (${label})`, async () => {
      const c = await ctx(`a132-utm-${label.toLowerCase()}@example.com`, makeRepo());
      // The API request's own Referer is the bio page itself; it is not where the visitor came from.
      const view = await c.app.inject({
        method: 'GET',
        url: `/api/v2/public/smart-links/${c.slug}?utm_source=newsletter&utm_medium=email`,
        headers: { referer: `https://beeloftmetric.biz.id/bio/${c.slug}?utm_source=newsletter` }
      });
      const tracking = view.json().tracking;
      await c.app.inject({
        method: 'POST',
        url: `/api/v2/public/smart-links/${c.slug}/click`,
        headers: { referer: `https://beeloftmetric.biz.id/bio/${c.slug}?utm_source=newsletter` },
        payload: { buttonId: 'btn-a', ...tracking, utmSource: 'newsletter', utmMedium: 'email' }
      });

      const evs = await c.events();
      expect(evs).toHaveLength(2);
      for (const ev of evs) {
        expect(ev.utmSource).toBe('newsletter');
        expect(ev.utmMedium).toBe('email');
        expect(ev.referrer).toBeNull();
      }
      const sources = Object.fromEntries((await c.realtime()).topReferrers.map((r) => [r.source, r.visitors]));
      expect(sources).toEqual({ newsletter: 1 });
    });
  }

  it('attributes the referring page from navigation context and sanitizes it', async () => {
    const c = await ctx('a132-ref@example.com');
    await c.app.inject({
      method: 'GET',
      url: `/api/v2/public/smart-links/${c.slug}?ref=${encodeURIComponent('https://www.instagram.com/brand/?token=secret#frag')}`,
      headers: { referer: `https://beeloftmetric.biz.id/bio/${c.slug}` }
    });
    const evs = await c.events();
    expect(evs[0].referrer).toBe('https://www.instagram.com/brand/');
    expect(evs[0].utmSource).toBeNull();
    const sources = Object.fromEntries((await c.realtime()).topReferrers.map((r) => [r.source, r.visitors]));
    expect(sources).toEqual({ 'www.instagram.com': 1 });
  });

  it('bounds attacker-controlled identity and UTM input', async () => {
    const c = await ctx('a132-bounds@example.com');
    await c.app.inject({
      method: 'GET',
      url: `/api/v2/public/smart-links/${c.slug}?visitorId=${'v'.repeat(500)}&utm_source=${encodeURIComponent('news\nletter' + 'x'.repeat(300))}`
    });
    const ev = (await c.events())[0];
    expect(ev.visitorId.length).toBeLessThanOrEqual(64);
    expect(ev.utmSource!.length).toBeLessThanOrEqual(80);
    expect(ev.utmSource).not.toMatch(/[\r\n]/);
  });
});
