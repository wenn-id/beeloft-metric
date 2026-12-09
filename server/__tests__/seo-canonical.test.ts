import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getCanonicalHostRedirect,
  resolveRouteSeoMeta,
  rewriteSpaHtmlForRoute
} from '../cloudflare/seoHtml.js';

const INDEX_HTML = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

describe('SEO Edge Canonical, WWW 301 Redirect, and Private Noindex', () => {
  it('redirects www.voution.com and legacy beeloftmetric.biz.id to apex https://voution.com preserving path and query', () => {
    expect(getCanonicalHostRedirect('https://www.voution.com/pricing?plan=starter')).toBe(
      'https://voution.com/pricing?plan=starter'
    );
    expect(getCanonicalHostRedirect('https://www.voution.com/')).toBe('https://voution.com/');
    expect(getCanonicalHostRedirect('https://beeloftmetric.biz.id/docs?ref=old')).toBe(
      'https://voution.com/docs?ref=old'
    );
    expect(getCanonicalHostRedirect('https://www.beeloftmetric.biz.id/')).toBe('https://voution.com/');
    expect(getCanonicalHostRedirect('https://voution.com/pricing')).toBeNull();
  });

  it('assigns self-referencing canonical URLs and route-specific titles to every sitemap public page', () => {
    const sitemap = fs.readFileSync(path.resolve(process.cwd(), 'public/sitemap.xml'), 'utf8');
    const locs = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)).map((m) => m[1]);
    expect(locs.length).toBeGreaterThanOrEqual(6);

    for (const loc of locs) {
      const u = new URL(loc);
      const { html, meta } = rewriteSpaHtmlForRoute(INDEX_HTML, u.pathname);
      expect(meta.indexable).toBe(true);
      expect(meta.canonicalUrl).toBe(loc);
      expect(html).toContain(`<link rel="canonical" href="${loc}" />`);
      expect(html).toContain(`<meta property="og:url" content="${loc}" />`);
      expect(html).toContain('Voution');
      expect(html).not.toContain('noindex');
    }
    expect(locs).toContain('https://voution.com/docs');
    expect(locs).toContain('https://voution.com/changelog');
  });

  it('supports custom canonical origin overrides', () => {
    const docsMeta = resolveRouteSeoMeta('/docs', 'https://preview.voution.com');
    expect(docsMeta.indexable).toBe(true);
    expect(docsMeta.canonicalUrl).toBe('https://preview.voution.com/docs');
    expect(docsMeta.title).toContain('Voution');
    expect(
      getCanonicalHostRedirect('https://www.preview.voution.com/changelog', 'https://preview.voution.com')
    ).toBe('https://preview.voution.com/changelog');
  });

  it('canonicalizes /public/smartlink/:slug to /bio/:slug', () => {
    const meta = resolveRouteSeoMeta('/public/smartlink/kopi-nusantara');
    expect(meta.indexable).toBe(true);
    expect(meta.canonicalUrl).toBe('https://voution.com/bio/kopi-nusantara');
  });

  it('marks private app, auth, and shared studio routes as noindex without canonical pointing to /', () => {
    for (const route of ['/evolution/brandSummary', '/planner', '/user-settings/notifications', '/oauth/callback', '/reporting/studio/public/abc123']) {
      const { html, meta } = rewriteSpaHtmlForRoute(INDEX_HTML, route);
      expect(meta.indexable).toBe(false);
      expect(meta.canonicalUrl).toBeNull();
      expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
      expect(html).not.toContain('rel="canonical"');
    }
  });
});
