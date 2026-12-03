import { describe, expect, it } from 'vitest';
import { referrerHostLabel } from '../services/referrerHost.js';
import { sanitizeTelemetryReferrer } from '../services/trackerScript.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { PlatformRepository, WebEventRow } from '../types.js';
import { createSqliteD1Adapter } from './sqliteD1Helper.js';

const REPOS = [
  ['memory', () => new MemoryPlatformRepository() as PlatformRepository],
  ['D1', () => new D1PlatformRepository(createSqliteD1Adapter().db) as PlatformRepository]
] as const;

const BLOG_ID = 144001;

function realtime(repo: PlatformRepository) {
  return repo.aggregateRealtimeWebEvents(
    BLOG_ID,
    new Date(Date.now() - 30 * 60000).toISOString(),
    new Date(Date.now() - 5 * 60000).toISOString()
  );
}

function seeder(repo: PlatformRepository) {
  let seq = 0;
  return (visitorId: string, referrer: string | null, patch: Partial<WebEventRow> = {}) =>
    repo.insertWebEvent({
      id: `wev_a144_${(seq += 1)}`,
      blogId: BLOG_ID,
      visitorId,
      sessionId: `ses-${visitorId}`,
      eventType: 'pageview',
      path: '/p',
      eventName: 'page_view',
      utmSource: null,
      utmMedium: null,
      // Stored exactly as the collector stores it: normalised once by the URL parser at ingest.
      referrer: referrer === null ? null : sanitizeTelemetryReferrer(referrer) ?? referrer,
      countryCode: 'ID',
      countryName: 'Indonesia',
      createdAt: new Date(Date.now() - 60000).toISOString(),
      ...patch
    });
}

describe('Analytics audit #31 (#144): D1 and memory split the same referrer into the same host', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`two IPv6 referrers are two hosts with one visitor each, not one "[2001" bucket of two (${label})`, async () => {
      const repo = makeRepo();
      const insert = seeder(repo);
      await insert('vis-1', 'https://[2001:db8::1]/p');
      await insert('vis-2', 'https://[2001:db8::2]/p');

      const rt = await realtime(repo);
      expect(rt.topReferrers).toEqual([
        { source: '[2001:db8::1]', visitors: 1 },
        { source: '[2001:db8::2]', visitors: 1 }
      ]);
      expect(rt.topReferrers.some((r) => r.source === '[2001')).toBe(false);
    });

    it(`ports, case, IPv6 with a port and scheme-less legacy values land in one bucket per host (${label})`, async () => {
      const repo = makeRepo();
      const insert = seeder(repo);
      await insert('vis-1', 'https://Shop.Example:8443/a');
      await insert('vis-2', 'http://shop.example/b');
      await insert('vis-3', 'https://[2001:DB8::1]:8443/c');
      await insert('vis-4', 'https://[2001:db8::1]/d');
      // Legacy rows written before ingest normalisation: no scheme, raw host:port.
      await insert('vis-5', 'News.Example:8080/story');
      await insert('vis-6', 'news.example');
      await insert('vis-7', null);
      await insert('vis-8', 'https://ignored.example/x', { utmSource: 'newsletter' });

      const rt = await realtime(repo);
      expect(rt.topReferrers).toEqual([
        { source: '[2001:db8::1]', visitors: 2 },
        { source: 'news.example', visitors: 2 },
        { source: 'shop.example', visitors: 2 },
        { source: 'Direct / None', visitors: 1 },
        { source: 'newsletter', visitors: 1 }
      ]);
    });
  }

  it('both stores return the identical list for the same events', async () => {
    const lists = [];
    for (const [, makeRepo] of REPOS) {
      const repo = makeRepo();
      const insert = seeder(repo);
      const refs = [
        'https://[2001:db8::1]/p',
        'https://[2001:db8::2]/p',
        'https://[::1]:3000/',
        'https://a.example:444/x',
        'A.EXAMPLE/y',
        'b.example:81'
      ];
      for (const [i, ref] of refs.entries()) await insert(`vis-${i}`, ref);
      lists.push((await realtime(repo)).topReferrers);
    }
    expect(lists[1]).toEqual(lists[0]);
    expect(lists[0]).toHaveLength(5);
  });

  it('the shared rule keeps a bracketed IPv6 literal whole and drops ports', () => {
    expect(referrerHostLabel('https://[2001:db8::1]/p')).toBe('[2001:db8::1]');
    expect(referrerHostLabel('https://[2001:db8::2]:8443/p')).toBe('[2001:db8::2]');
    expect(referrerHostLabel(' https://Shop.Example:8443/a ')).toBe('shop.example');
    expect(referrerHostLabel('news.example:8080/story')).toBe('news.example');
  });
});
