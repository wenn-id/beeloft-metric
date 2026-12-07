const CANONICAL_ORIGIN = 'https://beeloftmetric.biz.id';

export interface RouteSeoMeta {
  indexable: boolean;
  canonicalUrl: string | null;
  title: string;
  description: string;
}

const PUBLIC_SEO_ROUTES: Record<string, Omit<RouteSeoMeta, 'indexable' | 'canonicalUrl'>> = {
  '/': {
    title: 'BeeloftMetric | Social Analytics, Scheduling & 3D Telemetry',
    description:
      'Multi-channel social analytics, UMKM Command Center, 3D real-time visitor globe, publishing calendar, Comment-to-DM automation, Unified Inbox, and SmartLinks on Cloudflare Edge.'
  },
  '/pricing': {
    title: 'Pricing & 7-Day Free Trial | BeeloftMetric',
    description:
      'Compare Free, Starter, Advanced, and Enterprise plans for multi-channel social analytics, scheduling, SmartLinks, and Ads reporting.'
  },
  '/register': {
    title: 'Start 7-Day Free Trial | BeeloftMetric',
    description:
      'Create your BeeloftMetric account and start a 7-day free trial with multi-channel social analytics, UMKM Command Center, and Planner.'
  },
  '/login': {
    title: 'Sign In | BeeloftMetric',
    description:
      'Sign in to your BeeloftMetric workspace to manage social analytics, publishing calendar, unified inbox, and proactive brand alerts.'
  },
  '/legal': {
    title: 'Privacy & Terms | BeeloftMetric',
    description:
      'BeeloftMetric privacy policy, terms of service, data handling, and connected platform compliance details.'
  },
  '/privacy': {
    title: 'Privacy Policy | BeeloftMetric',
    description:
      'How BeeloftMetric collects, encrypts, protects, and deletes account and connected social platform data.'
  },
  '/terms': {
    title: 'Terms of Service | BeeloftMetric',
    description:
      'Terms of service governing the use of BeeloftMetric analytics, scheduling, SmartLinks, and reporting tools.'
  }
};

export function normalizeSeoPath(rawPathname: string): string {
  const trimmed = (rawPathname || '/').trim();
  if (!trimmed || trimmed === '/') return '/';
  const collapsed = trimmed.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  return collapsed || '/';
}

export function getCanonicalHostRedirect(rawUrl: string): string | null {
  const url = new URL(rawUrl);
  if (url.hostname.toLowerCase() === 'www.beeloftmetric.biz.id') {
    const targetPath = url.pathname === '/' ? '/' : url.pathname.replace(/\/+$/, '') || '/';
    return `${CANONICAL_ORIGIN}${targetPath}${url.search}`;
  }
  return null;
}

export function resolveRouteSeoMeta(rawPathname: string): RouteSeoMeta {
  const pathname = normalizeSeoPath(rawPathname);
  const lower = pathname.toLowerCase();

  const exact = PUBLIC_SEO_ROUTES[lower];
  if (exact) {
    const canonicalUrl = lower === '/' ? `${CANONICAL_ORIGIN}/` : `${CANONICAL_ORIGIN}${lower}`;
    return {
      indexable: true,
      canonicalUrl,
      title: exact.title,
      description: exact.description
    };
  }

  // Public SmartLink bio pages: canonicalize /public/smartlink/:slug -> /bio/:slug
  const bioMatch = pathname.match(/^\/(?:bio|public\/smartlink)\/([A-Za-z0-9_-]{2,80})$/);
  if (bioMatch) {
    const slug = bioMatch[1];
    return {
      indexable: true,
      canonicalUrl: `${CANONICAL_ORIGIN}/bio/${encodeURIComponent(slug)}`,
      title: `SmartLink Bio | BeeloftMetric`,
      description: 'Public SmartLink bio page powered by BeeloftMetric.'
    };
  }

  return {
    indexable: false,
    canonicalUrl: null,
    title: 'BeeloftMetric',
    description: 'BeeloftMetric workspace.'
  };
}

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function rewriteSpaHtmlForRoute(html: string, rawPathname: string): { html: string; meta: RouteSeoMeta } {
  const meta = resolveRouteSeoMeta(rawPathname);
  let out = html;

  out = out.replace(/<title>[^<]*<\/title>/i, `<title>${escapeAttr(meta.title)}</title>`);
  out = out.replace(
    /<meta\s+name="description"[\s\S]*?\/>/i,
    `<meta name="description" content="${escapeAttr(meta.description)}" />`
  );
  out = out.replace(
    /<meta\s+property="og:title"[\s\S]*?\/>/i,
    `<meta property="og:title" content="${escapeAttr(meta.title)}" />`
  );
  out = out.replace(
    /<meta\s+property="og:description"[\s\S]*?\/>/i,
    `<meta property="og:description" content="${escapeAttr(meta.description)}" />`
  );

  if (meta.indexable && meta.canonicalUrl) {
    out = out.replace(
      /<meta\s+property="og:url"[\s\S]*?\/>/i,
      `<meta property="og:url" content="${escapeAttr(meta.canonicalUrl)}" />`
    );
    out = out.replace(
      /<link\s+rel="canonical"[\s\S]*?\/>/i,
      `<link rel="canonical" href="${escapeAttr(meta.canonicalUrl)}" />`
    );
  } else {
    // Non-indexable app/auth routes must NOT declare canonical to "/" (which triggers GSC "Alternate page with proper canonical tag").
    out = out.replace(
      /<link\s+rel="canonical"[\s\S]*?\/>/i,
      '<meta name="robots" content="noindex, nofollow" />'
    );
  }

  return { html: out, meta };
}
