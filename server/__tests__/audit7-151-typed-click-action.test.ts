import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { buildEmbedTrackerScript } from '../services/trackerScript.js';
import { factsOfEvent } from '../services/webEventFacts.js';
import { isBrandTrafficEvent, isWebClickEvent, isWebInteractionEvent } from '../services/webEventProducers.js';
import type { PlatformRepository, WebEventRow } from '../types.js';
import { createBrandHarness, REPOS } from './audit7Batch7Harness.js';

type Beacon = Record<string, unknown>;

/** The brand's embed on https://shop.example/pricing; returns what it posts to the collector. */
function loadPage() {
  const posts: Beacon[] = [];
  const clickHandlers: Array<(ev: unknown) => void> = [];
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const sandbox: Record<string, unknown> = {
    document: {
      currentScript: { getAttribute: (name: string) => (name === 'data-key' ? 'bm_trk_test' : null) },
      referrer: '',
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (type === 'click') clickHandlers.push(fn);
      }
    },
    location: { search: '', pathname: '/pricing', hostname: 'shop.example' },
    localStorage: storage,
    sessionStorage: storage,
    history: {},
    navigator: { webdriver: false },
    URLSearchParams,
    URL,
    setTimeout,
    clearTimeout,
    fetch: (_url: string, init: { body: string }) => {
      posts.push(JSON.parse(init.body));
      return Promise.resolve({ ok: true, status: 200, headers: { get: () => null } });
    }
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => undefined;
  vm.runInContext(buildEmbedTrackerScript('https://collector.example'), vm.createContext(sandbox));
  const tracker = sandbox.BeeloftTracker as {
    track: (name?: string, opts?: { click?: boolean }) => void;
    trackClick: (name?: string) => void;
  };
  const clickOutbound = (href: string) => {
    for (const fn of clickHandlers) fn({ target: { closest: () => ({ href, hostname: new URL(href).hostname }) } });
  };
  return { posts, tracker, clickOutbound };
}

async function ctx(email: string, repo: PlatformRepository) {
  const h = await createBrandHarness(email, repo);
  await h.mutate((_ws, brand) => {
    brand.connections.web.connected = true;
    brand.connections.web.verified = true;
  });
  const trackingKey = (await h.workspace()).brands.find((b) => b.blogId === h.blogId)!.trackingKey;
  let seq = 0;
  const collect = (beacon: Beacon, headers: Record<string, string> = {}) =>
    h.app.inject({
      method: 'POST',
      url: '/s/collect',
      headers,
      payload: { visitorId: 'vis_a151', sessionId: 'ses_a151', path: '/pricing', ...beacon, trackingKey }
    });
  /** A stored row, as written by an earlier version of the collector. */
  const insert = (patch: Partial<WebEventRow>, createdAt = new Date().toISOString()) =>
    repo.insertWebEvent({
      id: `wev_a151_${(seq += 1)}`,
      blogId: h.blogId,
      visitorId: 'vis_a151',
      sessionId: 'ses_a151',
      eventType: 'event',
      path: '/pricing',
      eventName: 'custom_event',
      utmSource: null,
      utmMedium: null,
      referrer: null,
      countryCode: null,
      countryName: null,
      createdAt,
      ...patch
    });
  /** Today's website totals straight from the repository aggregate. */
  const today = async () => {
    const rows = await repo.aggregateWebDailyMetrics(
      h.blogId,
      new Date(Date.now() - 86400000).toISOString(),
      new Date(Date.now() + 60000).toISOString()
    );
    return rows.reduce(
      (t, r) => ({
        impressions: t.impressions + (r.impressions ?? 0),
        interactions: t.interactions + (r.interactions ?? 0),
        clicks: t.clicks + (r.clicks ?? 0)
      }),
      { impressions: 0, interactions: 0, clicks: 0 }
    );
  };
  /** Sum of the clicks column of the daily CSV export for the website channel. */
  const csvClicks = async () => {
    const res = await h.get(`/api/v2/evolution/export.csv?blogId=${h.blogId}&network=web&days=7`);
    expect(res.statusCode).toBe(200);
    const [header, ...rows] = res.body.trim().split('\r\n').map((l) => l.split(','));
    const col = header.indexOf('clicks');
    expect(col).toBeGreaterThanOrEqual(0);
    return rows.reduce((sum, r) => sum + (Number(r[col]) || 0), 0);
  };
  return { ...h, collect, insert, today, csvClicks };
}

const ev = (eventType: WebEventRow['eventType'], eventName: string) => ({ eventType, eventName });

describe('Analytics audit #38 (#151): a click is a measured action, not a name containing "click"', () => {
  it('classifier: exact actions only', () => {
    // The typed actions.
    expect(isWebClickEvent(ev('click', 'outbound_click:https://partner.example/'))).toBe(true);
    expect(isWebClickEvent(ev('click', 'add_to_cart'))).toBe(true);
    expect(isWebClickEvent(ev('smartlink_click', 'click:Shop'))).toBe(true);
    // The embed's own outbound action as stored before the typed action existed.
    expect(isWebClickEvent(ev('event', 'outbound_click'))).toBe(true);
    expect(isWebClickEvent(ev('event', 'outbound_click:https://partner.example/a'))).toBe(true);
    expect(isWebClickEvent(ev('event', 'OUTBOUND_CLICK'))).toBe(true);
    // Names that merely contain the word.
    for (const name of ['nonclick_impression', 'button_click', 'clickthrough_view', 'outbound_clicks_total', 'click']) {
      expect(isWebClickEvent(ev('event', name))).toBe(false);
      // Still an interaction the site reported.
      expect(isWebInteractionEvent(ev('event', name))).toBe(true);
    }
    // A page load is never a click, whatever it is called.
    expect(isWebClickEvent(ev('pageview', 'outbound_click'))).toBe(false);
    expect(isWebClickEvent(ev('machine', 'outbound_click'))).toBe(false);
    // The materialised facts use the same classification.
    expect(factsOfEvent(ev('event', 'nonclick_impression'))).toEqual({ impressions: 0, interactions: 1, clicks: 0 });
    expect(factsOfEvent(ev('click', 'outbound_click'))).toEqual({ impressions: 0, interactions: 1, clicks: 1 });
    // A typed click is brand traffic of the site.
    expect(isBrandTrafficEvent({ ...ev('click', 'add_to_cart'), path: '/pricing', sessionId: 'ses_abc' })).toBe(true);
  });

  it('embed: an outbound link is sent as the typed action; custom events are clicks only when mapped', () => {
    const page = loadPage();
    page.clickOutbound('https://partner.example/deal');
    page.tracker.track('nonclick_impression');
    page.tracker.track('add_to_cart', { click: true });
    page.tracker.trackClick('hero_cta');
    page.tracker.track('button_click');
    const sent = page.posts.map((p) => [p.eventType, p.eventName, p.target]);
    expect(sent).toEqual([
      ['pageview', 'page_view', null],
      ['click', 'outbound_click', 'https://partner.example/deal'],
      ['event', 'nonclick_impression', null],
      ['click', 'add_to_cart', null],
      ['click', 'hero_cta', null],
      ['event', 'button_click', null]
    ]);
  });

  for (const [label, makeRepo] of REPOS) {
    it(`one custom event named nonclick_impression: 0 clicks in the daily CSV, 1 interaction (${label})`, async () => {
      const c = await ctx(`a151-repro-${label.toLowerCase()}@example.com`, makeRepo());
      const res = await c.collect({ eventType: 'event', eventName: 'nonclick_impression' });
      expect(res.statusCode).toBe(200);
      // Was 1 on both backends.
      expect(await c.csvClicks()).toBe(0);
      expect(await c.today()).toEqual({ impressions: 0, interactions: 1, clicks: 0 });
    });

    it(`typed clicks from the embed and mapped conversions are counted, once each (${label})`, async () => {
      const c = await ctx(`a151-typed-${label.toLowerCase()}@example.com`, makeRepo());
      const page = loadPage();
      page.clickOutbound('https://partner.example/deal');
      page.tracker.track('add_to_cart', { click: true });
      page.tracker.track('button_click');
      for (const beacon of page.posts) expect((await c.collect(beacon)).statusCode).toBe(200);

      // 1 page load, 1 outbound click, 1 mapped click, 1 custom event that only has "click" in its name.
      expect(await c.today()).toEqual({ impressions: 1, interactions: 3, clicks: 2 });
      expect(await c.csvClicks()).toBe(2);
      const stored = await c.repo.listWebEventsSince(c.blogId, new Date(Date.now() - 3600000).toISOString(), 50);
      expect(stored.map((r) => r.eventType).sort()).toEqual(['click', 'click', 'event', 'pageview']);
    });

    it(`stored history: only the embed's own outbound action and SmartLink clicks stay clicks (${label})`, async () => {
      const c = await ctx(`a151-history-${label.toLowerCase()}@example.com`, makeRepo());
      // Rows as earlier versions stored them.
      await c.insert({ eventType: 'event', eventName: 'outbound_click', path: 'https://partner.example/old' });
      await c.insert({ eventType: 'event', eventName: 'outbound_click:https://partner.example/new' });
      await c.insert({ eventType: 'smartlink_click', eventName: 'click:Shop', path: '/bio/shop' });
      await c.insert({ eventType: 'event', eventName: 'nonclick_impression' });
      await c.insert({ eventType: 'event', eventName: 'button_click' });
      await c.insert({ eventType: 'event', eventName: 'clickthrough_view' });
      await c.insert({ eventType: 'pageview', eventName: 'page_view' });

      // Old classifier: 6 clicks. Exact actions: 3.
      expect(await c.today()).toEqual({ impressions: 1, interactions: 6, clicks: 3 });
      expect(await c.csvClicks()).toBe(3);
    });

    it(`an automated client that sends a click is stored as machine and is not a click (${label})`, async () => {
      const c = await ctx(`a151-bot-${label.toLowerCase()}@example.com`, makeRepo());
      const res = await c.collect({ eventType: 'click', eventName: 'outbound_click' }, { 'user-agent': 'Googlebot/2.1' });
      expect(res.statusCode).toBe(200);
      expect(await c.today()).toEqual({ impressions: 0, interactions: 0, clicks: 0 });
    });

    it(`retention materialises the same classification: 2 clicks, not 3 (${label})`, async () => {
      const c = await ctx(`a151-facts-${label.toLowerCase()}@example.com`, makeRepo());
      // 105 days old: past the 90-day raw retention.
      const old = new Date(Date.now() - 105 * 86400000);
      old.setUTCHours(9, 0, 0, 0);
      const at = (minute: number) => new Date(old.getTime() + minute * 60000).toISOString();
      await c.insert({ eventType: 'event', eventName: 'nonclick_impression' }, at(0));
      await c.insert({ eventType: 'click', eventName: 'outbound_click:https://partner.example/' }, at(1));
      await c.insert({ eventType: 'event', eventName: 'outbound_click:https://partner.example/' }, at(2));

      const pruned = await c.repo.pruneExpiredRecords(90);
      expect(pruned.deletedWebEvents).toBe(3);
      const day = old.toISOString().slice(0, 10);
      const facts = await c.repo.aggregateWebEventFacts(c.blogId, `${day}T00:00:00.000Z`, at(24 * 60));
      expect(facts).toEqual([{ date: day, impressions: 0, interactions: 3, clicks: 2 }]);
    });
  }
});
