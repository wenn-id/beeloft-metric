import { BRAND_NAME, DEFAULT_PUBLIC_URL } from '../config/brand.js';

export interface RouteSeoMeta {
  indexable: boolean;
  canonicalUrl: string | null;
  title: string;
  description: string;
}

const PUBLIC_SEO_ROUTES: Record<string, Omit<RouteSeoMeta, 'indexable' | 'canonicalUrl'>> = {
  '/': {
    title: `${BRAND_NAME} | AI-Ready Social Analytics, Publishing & Human-Approved MCP`,
    description:
      'Run social media with AI and publish only what you approve. Verified multi-channel analytics, Paid Ads ROAS, 3D real-time visitor globe, scheduling calendar, SmartLinks, and 6-gate MCP approval.'
  },
  '/pricing': {
    title: `Pricing & 14-Day Free Trial | ${BRAND_NAME}`,
    description:
      'Compare Free, Creator ($5 / Rp49k), Growth ($19 / Rp199k), and Agency ($59 / Rp649k) plans for verified social analytics, scheduling, Ads ROAS, PDF reporting, and MCP AI Agents.'
  },
  '/docs': {
    title: `API & MCP Docs | ${BRAND_NAME}`,
    description:
      'Connect Claude, ChatGPT, Antigravity, Cursor, or n8n to Voution via Remote MCP Streamable HTTP or OpenAPI 3.1 with strict 6-gate SHA-256 human approval.'
  },
  '/changelog': {
    title: `Changelog | ${BRAND_NAME}`,
    description:
      'Chronological product updates shipped on Voution: rebrand, 6-gate MCP connector, 90-day Instagram rebackfill, proactive alerts, content pillars, and mirror comparisons.'
  },
  '/register': {
    title: `Start 14-Day Free Trial | ${BRAND_NAME}`,
    description:
      `Create your ${BRAND_NAME} account and start a 14-day Growth free trial with multi-channel social analytics, Command Center, Ads ROAS, Planner, and Remote MCP.`
  },
  '/login': {
    title: `Sign In | ${BRAND_NAME}`,
    description:
      `Sign in to your ${BRAND_NAME} workspace to manage social analytics, publishing calendar, unified inbox, approval tasks, and proactive brand alerts.`
  },
  '/legal': {
    title: `Privacy & Terms | ${BRAND_NAME}`,
    description:
      `${BRAND_NAME} privacy policy, terms of service, data handling, and connected platform compliance details.`
  },
  '/privacy': {
    title: `Privacy Policy | ${BRAND_NAME}`,
    description:
      `How ${BRAND_NAME} collects, encrypts, protects, and deletes account and connected social platform data.`
  },
  '/terms': {
    title: `Terms of Service | ${BRAND_NAME}`,
    description:
      `Terms of service governing the use of ${BRAND_NAME} analytics, scheduling, SmartLinks, MCP connector, and reporting tools.`
  }
};

export function normalizeSeoPath(rawPathname: string): string {
  const trimmed = (rawPathname || '/').trim();
  if (!trimmed || trimmed === '/') return '/';
  const collapsed = trimmed.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  return collapsed || '/';
}

const LEGACY_REDIRECT_HOSTS = new Set(['beeloftmetric.biz.id', 'www.beeloftmetric.biz.id']);

export function getCanonicalHostRedirect(
  rawUrl: string,
  canonicalOrigin = DEFAULT_PUBLIC_URL
): string | null {
  const url = new URL(rawUrl);
  const canonical = new URL(canonicalOrigin);
  const host = url.hostname.toLowerCase();
  const canonicalHost = canonical.hostname.toLowerCase();
  if (
    host === `www.${canonicalHost}` ||
    (canonicalHost !== 'beeloftmetric.biz.id' && LEGACY_REDIRECT_HOSTS.has(host))
  ) {
    const targetPath = url.pathname === '/' ? '/' : url.pathname.replace(/\/+$/, '') || '/';
    return `${canonical.origin}${targetPath}${url.search}`;
  }
  return null;
}

export function resolveRouteSeoMeta(
  rawPathname: string,
  canonicalOrigin = DEFAULT_PUBLIC_URL
): RouteSeoMeta {
  const origin = canonicalOrigin.replace(/\/+$/, '');
  const pathname = normalizeSeoPath(rawPathname);
  const lower = pathname.toLowerCase();

  const exact = PUBLIC_SEO_ROUTES[lower];
  if (exact) {
    const canonicalUrl = lower === '/' ? `${origin}/` : `${origin}${lower}`;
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
      canonicalUrl: `${origin}/bio/${encodeURIComponent(slug)}`,
      title: `SmartLink Bio | ${BRAND_NAME}`,
      description: `Public SmartLink bio page powered by ${BRAND_NAME}.`
    };
  }

  return {
    indexable: false,
    canonicalUrl: null,
    title: BRAND_NAME,
    description: `${BRAND_NAME} workspace.`
  };
}

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function rewriteSpaHtmlForRoute(
  html: string,
  rawPathname: string,
  canonicalOrigin = DEFAULT_PUBLIC_URL
): { html: string; meta: RouteSeoMeta } {
  const meta = resolveRouteSeoMeta(rawPathname, canonicalOrigin);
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
