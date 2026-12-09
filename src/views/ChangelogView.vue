<template>
  <div class="bm-public-page bm-changelog-page">
    <a href="#changelog-main" class="bm-skip-link">Skip to content</a>
    <BrandHeaderPublic />

    <main id="changelog-main" class="bm-cl-container" tabindex="-1">
      <header class="bm-cl-hero">
        <span class="bm-cl-eyebrow">Product Updates</span>
        <h1>Voution Changelog</h1>
        <p class="bm-cl-sub">
          Honest, reverse-chronological record of shipped features, data-accuracy fixes, and infrastructure upgrades.
        </p>
      </header>

      <div class="bm-cl-list">
        <article v-for="entry in releases" :key="entry.version" class="bm-cl-entry">
          <div class="bm-cl-meta">
            <time class="tabular-nums">{{ entry.date }}</time>
            <span class="bm-cl-tag">{{ entry.tag }}</span>
          </div>
          <h2>{{ entry.title }}</h2>
          <p class="bm-cl-summary">{{ entry.summary }}</p>
          <ul>
            <li v-for="bullet in entry.items" :key="bullet">{{ bullet }}</li>
          </ul>
        </article>
      </div>
    </main>
  </div>
</template>

<script setup lang="ts">
import BrandHeaderPublic from '@/components/common/BrandHeaderPublic.vue';

const releases = [
  {
    version: '2026.12.09-voution-com',
    date: 'Dec 9, 2026',
    tag: 'Domain Cutover',
    title: 'Primary domain live at voution.com (zero-downtime cutover)',
    summary:
      'Bound voution.com and www.voution.com directly on Cloudflare Edge with automatic 301 page redirects from www.voution.com and legacy beeloftmetric.biz.id while keeping dual-hosted API, webhook, tracker, and MCP endpoints uninterrupted.',
    items: [
      'Updated canonical SEO tags, OpenGraph metadata, robots.txt, sitemap.xml, OpenAPI 3.1, MCP OAuth 2.1 discovery URLs, and plugins/voution/ manifests to https://voution.com.',
      'Preserved legacy /api/*, /mcp, /oauth/*, /.well-known/*, and /tracker.js routes on beeloftmetric.biz.id alongside voution.com so existing integrations and webhooks stay online.',
      'Provisioned media.voution.com with Let\'s Encrypt TLS on Oracle VPS Caddy (dual-hosted alongside media.beeloftmetric.biz.id), enabled https://voution.com CORS, and switched verified Resend EMAIL_FROM to no-reply@voution.com.'
    ]
  },
  {
    version: '2026.12.09-phase4',
    date: 'Dec 9, 2026',
    tag: 'MCP OAuth 2.1',
    title: 'Phase 4: Brand update to Voution + OAuth 2.1 PKCE Remote MCP & DCR',
    summary:
      'Updated the brand identity to Voution (github.com/wenn-id/voution) and shipped spec-compliant OAuth 2.1 + PKCE (S256) + Dynamic Client Registration for 1-click Remote MCP setup in Claude, ChatGPT, Cursor, and MCP Inspector while keeping 6-gate human approval intact.',
    items: [
      'Added RFC 9728 Protected Resource Metadata (/.well-known/oauth-protected-resource & /mcp suffix) and RFC 8414 Authorization Server Metadata (/.well-known/oauth-authorization-server & /.well-known/openid-configuration), plus RFC 9728 WWW-Authenticate discovery header on 401 POST /mcp.',
      'Added RFC 7591 Dynamic Client Registration (POST /oauth/register) using self-authenticating HMAC-signed client_id values (zero database bloat on public registration) with strict redirect_uri validation (public HTTPS, loopback localhost/127.0.0.1, approved desktop MCP schemes).',
      'Built browser consent UI at /oauth/consent with mandatory PKCE S256 (rejects plain), granular MCP scope checkboxes, and optional per-brand role-scoped restriction; strictly requires a signed-in human browser session (API tokens receive 403 HUMAN_SESSION_REQUIRED).',
      'Added POST /oauth/token (supports application/x-www-form-urlencoded and JSON) with atomic single-use authorization code replay protection (revokes issued grant on replay), 1-hour access tokens, rotating 30-day refresh tokens with reuse-detection revocation, and RFC 7009 POST /oauth/revoke.',
      'Added Connected OAuth 2.1 AI Apps management and 1-click revocation in Settings -> API, MCP & 2FA; effective scopes intersect OAuth grant scopes with account-level MCP scopes for instant global kill-switch.'
    ]
  },
  {
    version: '2026.12.08-phase3',
    date: 'Dec 8, 2026',
    tag: 'Automation & Media',
    title: 'Phase 3: Flows v2, FB Messenger, AI Reply Agent & VPS ffmpeg pipeline',
    summary:
      'Upgraded Automation Flows with Story/DM triggers, mandatory-follow gates, natural delay presets, spam auto-hide, and auto-like; added Knowledge-backed Draft AI with human handoff and FB Messenger filters in Unified Inbox; upgraded self-hosted Oracle VPS media origin with ffmpeg auto-transcode, JPEG thumbnails, and chunked YouTube > 64 MB streaming upload.',
    items: [
      'Self-hosted Oracle VPS media server (media.beeloftmetric.biz.id, 97 GiB storage, Caddy TLS) now runs a serial ffmpeg/ffprobe worker to auto-transcode incompatible videos (.webm, .mov, non-H.264/yuv420p/AAC, >1080p) into social-ready H.264/AAC +faststart MP4 and extract JPEG poster thumbnails (/m/:id/thumb.jpg).',
      'Added chunked 8 MiB disk-streaming YouTube Data API v3 resumable uploader (POST /internal/youtube/upload) with automatic delegation for VPS-hosted videos, unlocking uploads up to 1 GB with zero Worker RAM buffering.',
      'Upgraded Flows to support IG Comment-to-DM, keyword DM (dm_keyword), Story reply, Story mention, spam_guard auto-hide (IG hide / FB is_hidden), mandatory-follow gate, natural human delay presets (instant / 15-45s / 1-3m / 5-10m) via durable outbox scheduling, optional public reply rotation, and FB comment auto-like (TikTok honestly logged as API-unsupported).',
      'Surfaced Facebook Messenger subtype and Needs Human filters in Unified Inbox alongside manual Hide spam / Like comment moderation buttons.',
      'Shipped Knowledge-backed AI Reply Agent (FAQ/catalog/policy/uncompressed PDF docs per brand), Draft AI button with lexical RAG citations, confidence badge, and BOT_READY / NEEDS_HUMAN / HUMAN_ACTIVE handoff controls (human approval always required before sending).'
    ]
  },
  {
    version: '2026.12.08-phase2',
    date: 'Dec 8, 2026',
    tag: 'Publishing & R2',
    title: 'Phase 2: 11-platform live publishing, R2 multipart & Pro Planner',
    summary:
      'Expanded direct publishing from 6 to 11 destinations, shipped chunked Cloudflare R2 multipart uploads (up to 1 GB) with HTTP Range streaming, and upgraded the Planner with per-network overrides, side-by-side preview, CSV bulk import, and Idea Board.',
    items: [
      'Added live publishers for TikTok (direct video, Creator Inbox draft export, 35-photo carousel), YouTube/Shorts resumable upload, Pinterest API v5 pins, Telegram Bot API, and SSRF-safe Discord webhooks.',
      'Upgraded Instagram (Reels video, 24h Stories, collaborator handles, first comment), Facebook (photo/carousel/video + first comment), Threads (media + up to 11-part chained threads with delay), and LinkedIn (PDF document carousel).',
      'Added Cloudflare R2 chunked multipart media endpoints (/api/v2/media/multipart/*) with signed HMAC upload tokens, Part 1 magic-byte checks, .mov/.pdf support, and 206 Partial Content Range streaming (gated on MEDIA_BUCKET).',
      'Shipped Idempotency-Key deduplication on POST /api/v2/planner/posts, SHA-256 hashed per-network overrides, side-by-side multi-network preview, RFC 4180 CSV bulk import (up to 100 rows), and 4-stage Idea Board.'
    ]
  },
  {
    version: '2026.12.08-voution',
    date: 'Dec 8, 2026',
    tag: 'Rebrand & Pricing',
    title: 'BeeloftMetric is now Voution',
    summary:
      'Introduced the Voution global brand identity, aggressive Creator pricing ($5 / Rp49k per month), 14-day Growth free trial, and public Docs & Changelog pages.',
    items: [
      'Centralized brand configuration (src/config/brand.ts & server/config/brand.ts) for zero-downtime domain cutover to voution.app.',
      'New pricing ladder: Free ($0), Creator ($5 / Rp49k), Growth ($19 / Rp199k), and Agency ($59 / Rp649k) with USD/IDR toggle.',
      'Added public /docs (MCP + OpenAPI 3.1 quickstart and 18-tool catalog) and /changelog with canonical SEO and sitemap entries.',
      'Replaced legacy plugin bundle with plugins/voution/ (zero hardcoded tokens).'
    ]
  },
  {
    version: '2026.12.08-sync-mail',
    date: 'Dec 8, 2026',
    tag: 'Reliability',
    title: '90-day rebackfill, Stories archive protection, and mailer validation',
    summary:
      'Closed mid-history Instagram inventory gaps, isolated ephemeral Stories from feed post backfill quotas, and hardened transactional email sender validation.',
    items: [
      'Manual single-channel Sync live data now passes rebackfill=1 (up to 6 pages x 50 items) while preserving previously measured D1 reach and views.',
      'Excluded 24h Stories from the 300-row feed backfill cap and removed the 15-story per-sync truncation (now limit=50 with prioritized insight fetch).',
      'Added earliest-archive date banner in the Stories tab explaining Meta API active-only (<24h) retention.',
      'Validated EMAIL_FROM sender addresses before calling Resend so malformed values fall back safely without leaking secrets into provider logs.'
    ]
  },
  {
    version: '2026.12.08-mcp',
    date: 'Dec 8, 2026',
    tag: 'AI Agents',
    title: 'Remote MCP Server, OpenAPI 3.1 & 6-Gate Human Approval',
    summary:
      'Shipped stateless Streamable HTTP MCP at /mcp with 18 tools, 3 prompts, toggleable scopes, audit log, and strict human-in-the-loop publishing controls.',
    items: [
      'Distinguished browser session cookies from API tokens; API tokens cannot self-approve tasks, rotate tokens, or escalate scopes (403 HUMAN_SESSION_REQUIRED).',
      'Closed direct REST bypasses for publishing posts, sending Inbox replies, and editing Ad campaigns via API token unless backed by an unconsumed SHA-256 approved task.',
      'Added interactive 1-click Copy Config snippets, masked token reveal, scope toggles, and 50-row agent activity log in Settings -> API, MCP & 2FA.',
      'Added AI Agent badges, immutable SHA-256 payload previews, and Executed status tracking in My Tasks.'
    ]
  },
  {
    version: '2026.12.07-seo',
    date: 'Dec 7, 2026',
    tag: 'SEO & Edge',
    title: 'Per-route edge canonicals and www -> apex 301 redirects',
    summary:
      'Eliminated duplicate homepage canonical tags across public and private SPA routes at the Cloudflare Worker edge.',
    items: [
      'Rewrote <link rel="canonical">, <title>, and og:url per public route while sending X-Robots-Tag: noindex, nofollow on authenticated workspace pages.',
      'Excluded static /assets/* bundles from Worker routing overhead via wrangler.toml negation rules.'
    ]
  },
  {
    version: '2026.12.06-intel',
    date: 'Dec 6, 2026',
    tag: 'Analytics',
    title: 'Command Center, Content Pillars, Mirror Comparison & Proactive Alerts',
    summary:
      'Added goal-paced monthly tracking, deterministic Weekly Action Briefs, cross-channel mirrored post audits, and automated viral/drop/health alerts.',
    items: [
      'Monthly goal targets (posts, reach, net followers, clicks) with expected-by-today pace status and 1-click Remix CTAs into Planner.',
      'Customizable Content Pillar keyword rules, per-post manual overrides, and Instagram/Facebook/TikTok mirrored post comparison.',
      'Automated viral breakout, reach drop, token expiry, and posting-gap alerts delivered in-app, via email, or SSRF-validated HTTPS webhook.'
    ]
  }
];
</script>

<style scoped>
.bm-cl-container {
  width: 100%;
  max-width: 820px;
  margin-inline: auto;
  padding: clamp(56px, 8vw, 96px) clamp(18px, 3vw, 36px) 84px;
  display: flex;
  flex-direction: column;
  gap: 2.5rem;
}

.bm-cl-hero {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.bm-cl-eyebrow {
  display: inline-flex;
  align-self: flex-start;
  padding: 0.3rem 0.7rem;
  border-radius: 999px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--bm-text-muted);
}

.bm-cl-hero h1 {
  font-family: var(--font-display);
  font-size: clamp(2.2rem, 5vw, 3.5rem);
  font-weight: 400;
  letter-spacing: -0.04em;
  line-height: 1.06;
  margin: 0;
}

.bm-cl-sub {
  margin: 0;
  color: var(--bm-text-muted);
  line-height: 1.6;
}

.bm-cl-list {
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}

.bm-cl-entry {
  padding: 1.5rem;
  border-radius: var(--bm-radius-lg, 14px);
  border: 1px solid var(--bm-divider);
  background: var(--bm-elevated, var(--bm-surface));
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.bm-cl-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.8rem;
  color: var(--bm-text-muted);
}

.bm-cl-tag {
  padding: 0.18rem 0.6rem;
  border-radius: 999px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  font-weight: 600;
  color: var(--bm-text);
}

.bm-cl-entry h2 {
  font-family: var(--font-display);
  font-size: 1.45rem;
  font-weight: 400;
  letter-spacing: -0.025em;
  margin: 0;
}

.bm-cl-summary {
  margin: 0;
  color: var(--bm-text-muted);
  line-height: 1.55;
}

.bm-cl-entry ul {
  margin: 0.25rem 0 0;
  padding-left: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  font-size: 0.92rem;
  line-height: 1.5;
}
</style>
