# Voutio Rebrand (Phase 1) & 5-Phase All-in-One Product Roadmap

**Date:** 2026-12-08
**Brand Name:** **Voutio** (target domain: `voutio.app` primary + optional `voutio.com` redirect; both returned RDAP `404` on 2026-12-08; confirm final registrar pricing & trademarks before purchasing)
**Current Live Host (kept intact until domain purchase):** `https://beeloftmetric.biz.id`
**Market Direction:** Global-first (English primary, optional Indonesian toggle on marketing pages), dual currency **USD (Stripe) + IDR (Midtrans QRIS/VA)**, aggressive Creator entry tier (`$5 / Rp49,000`).

---

## Full 5-Phase Product Roadmap

| Phase | Scope | Goal |
|---|---|---|
| **Phase 1 (Current)** | **Rebrand to Voutio + New Pricing + Public Marketing (`/`, `/pricing`, `/docs`, `/changelog`) + Payment Cutover Prep** | Clean public identity decoupled from `Beeloft`, aggressive global/local pricing, public AI/MCP docs & changelog, ready for domain cutover without downtime. |
| **Phase 2** | **Publishing Parity (6 -> 10+ Platforms) & Cloudflare R2 Media** | Activate R2 multipart uploads for large videos (500 MB-1 GB). Add live publishing for **TikTok** (video/photo carousel + draft export), **YouTube/Shorts**, **IG Stories & Collab**, **Pinterest**, **Telegram** (bot), **Discord**. Add Threads multi-part (up to 11 with delay), LinkedIn PDF carousel, per-account overrides, side-by-side preview, CSV bulk import, Idea Board, `Idempotency-Key`. |
| **Phase 3** | **DM/Comment Automation & AI Reply Agent** | Upgrade `Flows` to IG Comment-to-DM, keyword DM, Story reply/mention, mandatory-follow gate, natural delay presets, spam keyword auto-hide, auto-like (FB/TikTok), FB Messenger in unified Inbox, plus Knowledge-backed AI Reply Agent (FAQ/catalog/PDF) with *Draft AI* button & human handoff. |
| **Phase 4** | **MCP OAuth 2.1 & Ecosystem Distribution** | Add OAuth 2.1 (PKCE + dynamic client registration) to `/mcp` for 1-click install in Claude Connector Directory & ChatGPT Custom MCP while keeping Voutio's unique **6-gate SHA-256 human-in-the-loop approval** + role-scoped team MCP. |
| **Phase 5** | **Public OAuth App Reviews** | Submit **Voutio** (on `voutio.app`) to Meta (IG/FB/Messenger), Threads, TikTok, and Google/YouTube App Reviews for unrestricted public sign-ups. |

---

## Phase 1 Design Spec: Voutio Rebrand (Zero-Downtime Safe)

### 1. Canonical Brand Config (Single Source of Truth)
Create two tiny, zero-dependency config modules:
- `server/config/brand.ts`
- `src/config/brand.ts`

Holding:
- `BRAND_NAME = 'Voutio'`
- `BRAND_SLUG = 'voutio'`
- `BRAND_TAGLINE = 'Run social media with AI. Publish only what you approve.'`
- `DEFAULT_PUBLIC_URL = 'https://beeloftmetric.biz.id'` (overridden automatically by `env.PUBLIC_APP_URL` once `voutio.app` is purchased)
- `DEFAULT_SUPPORT_EMAIL = 'support@beeloftmetric.biz.id'` (switchable via env)
- `DEFAULT_FROM_EMAIL = 'no-reply@beeloftmetric.biz.id'` (switchable via `EMAIL_FROM` secret)

### 2. Visual Identity & Logo Mark
- Replace the triangle/prism mark in `public/favicon.svg`, `public/manifest.webmanifest`, `index.html`, navbar/auth headers, PDF export header, and `plugins/voutio/assets/logo.svg` with a sharp **Voutio geometric "V" + check-prism SVG mark** (high contrast in both light and dark modes).
- Keep the existing clean editorial typography and semantic CSS token system (`--bm-*` tokens stay intact internally to avoid pointless churn across 30+ stylesheets).

### 3. Rebrand Scope: What Changes Now vs What Waits for Domain Cutover
- **Renamed to Voutio now (22 `src`/`public` files + 37 `server`/`worker` files + test updates):**
  - All visible product names, headers, footers, empty states, notifications, and error strings (`BeeloftMetric` -> `Voutio`).
  - Page `<title>`, OpenGraph/Twitter tags, canonical route metadata (`server/cloudflare/seoHtml.ts`, `src/router/index.ts`, `index.html`, `public/manifest.webmanifest`).
  - Transactional email sender display name (`Voutio <no-reply@...>`) and email copy (`server/services/mailer.ts`, `server/routes/productionCore.ts`, `server/routes/productionExtras.ts`, `server/services/proactiveAlerts.ts`).
  - Exported PDF headers & CSV filename prefix (`voutio-*.csv`).
  - Legal pages (`/privacy`, `/terms` in `src/views/LegalView.vue`) and SmartLink / Reporting Studio public footers.
  - OpenAPI 3.1 metadata (`server/services/openApiSpec.ts`) and MCP `serverInfo` (`name: 'voutio'`), instructions, and prompts (`server/services/mcpServer.ts`).
  - New installable plugin bundle at `plugins/voutio/` (`plugin.json`, `mcp_config.json`, `.mcp.json`, `assets/logo.svg`, `skills/voutio/SKILL.md`, `README.md`) pointing to current live host until cutover (with `BEELOFT_API_TOKEN` -> `VOUTIO_API_TOKEN` placeholder, zero hardcoded secrets).
- **Intentionally kept unchanged for zero downtime / zero D1 migration:**
  - Cloudflare Worker name (`beeloft-metric`), D1 DB (`beeloft-metric-db`, `fd4b7da2-d61e-4f8c-ac2e-d919a04d76b2`), `wrangler.toml` routes (`beeloftmetric.biz.id` until `voutio.app` is bought).
  - Secret `EMAIL_FROM` (`no-reply@beeloftmetric.biz.id` until `voutio.app` is verified in Resend).
  - OAuth callback URLs (`https://beeloftmetric.biz.id/api/v2/oauth/*/callback`) so existing connected IG/FB/TikTok/Google accounts do not break.
  - Token prefixes (`bm_live_`, `bm_trk_`), auth header (`X-Mc-Auth` alongside `Authorization: Bearer`), CSS class prefix (`bm-`), and internal D1 plan enum strings (`FREE`, `STARTER`, `ADVANCED`, `ENTERPRISE_CUSTOM`).

### 4. New Global-First Pricing & Trial (`server/workspaceTemplate.ts`)
Internal D1 keys stay backwards-compatible; display labels, quotas, and prices update cleanly:

| Internal Key | Display Name | USD / mo (Stripe) | IDR / mo (Midtrans) | Brand Limit | Monthly Posts | Trial |
|---|---|---|---|---|---|---|
| `FREE` | **Free** | `$0` | `Rp0` | `1` | `20` | **14-day Growth trial** (`NEW_USER_TRIAL_DAYS = 14`, `NEW_USER_TRIAL_PLAN = 'ADVANCED'`, no credit card) |
| `STARTER` | **Creator** | **`$5`** | **`Rp49,000`** | `2` | Unlimited (`null`) | - |
| `ADVANCED` | **Growth** | **`$19`** | **`Rp199,000`** | `8` | Unlimited (`null`) | - |
| `ENTERPRISE_CUSTOM` | **Agency** | **`$59`** | **`Rp649,000`** | `30` | Unlimited (`null`) | - |

*Annual billing:* keep existing discount math in `billing.ts` / `PricingView.vue`, display both monthly and annual savings clearly, and allow seamless `USD` / `IDR` currency toggle on `/pricing` and in Settings -> Subscription & Plan.

### 5. Public Pages Upgrade (Global-First EN + Honest Positioning)
1. **Landing Page (`src/views/LandingView.vue`):**
   - Sharpen hero copy: *"Run social media with AI. Publish only what you approve."*
   - Add concise **EN / ID language toggle** on the hero/key value props (default **EN**).
   - Add **AI Agent Bar** (`Claude`, `ChatGPT`, `Antigravity`, `Cursor`, `n8n`) highlighting Remote MCP + OpenAPI 3.1 + 6-gate SHA-256 human approval.
   - Keep every capability claim **100% honest**: distinguish currently live features (6-network publish, 10+ channel analytics, IG Stories archive, Ads ROAS, Web tracker, PDF/Studio, MCP 6-gate approval) from planned Phase 2/3 roadmap items (no fabricated testimonials or user counts!).
2. **Pricing Page (`src/views/PricingView.vue`) & Settings Plan Tab (`UserSettingsView.vue`):**
   - Update all 4 tier cards to `Free / Creator ($5 / Rp49k) / Growth ($19 / Rp199k) / Agency ($59 / Rp649k)` with interactive `USD / IDR` toggle, transparent Free exclusions, payment badges (Stripe card + Midtrans QRIS/VA), and concise FAQ.
3. **New Public Docs Page (`src/views/DocsView.vue` -> `/docs`):**
   - Quick-start guide for **Remote MCP (`/mcp`)**, **OpenAPI 3.1 (`/api/v2/openapi.json`)**, copyable configs for Antigravity, Cursor, Claude Code/Desktop, ChatGPT Custom GPT Actions, and n8n, full 18-tool catalog grouped by Read / Safe Write / Approval-Gated Full Write, and plain-English explanation of the 6-gate SHA-256 human approval workflow.
4. **New Public Changelog Page (`src/views/ChangelogView.vue` -> `/changelog`):**
   - Clean reverse-chronological changelog of real shipped milestones (Voutio rebrand, 6-gate MCP + OpenAPI 3.1, 90d IG rebackfill & Stories archive, Proactive Alerts, Content Pillars & Mirror Comparison, UMKM Command Center, SEO canonicals).
5. **SEO & Sitemap (`server/cloudflare/seoHtml.ts`, `public/sitemap.xml`, `src/router/index.ts`):**
   - Add `/docs` and `/changelog` as indexable public canonical routes in `seoHtml.ts` and `public/sitemap.xml`.

### 6. Domain & Payment Cutover Playbook (`docs/VOUTIO_DOMAIN_CUTOVER.md`)
Write a concise operational checklist for when `voutio.app` (and/or `voutio.com`) is purchased and payment keys are ready:
- Cloudflare DNS + custom domain + 301 redirect from `beeloftmetric.biz.id` -> `voutio.app`
- `wrangler.toml` `PUBLIC_APP_URL` + Resend domain verification + `_dmarc` TXT + `wrangler secret put EMAIL_FROM`
- OAuth callback URI updates for Meta, Threads, TikTok, Google
- Stripe (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) & Midtrans (`MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY`, `MIDTRANS_IS_PRODUCTION`) secret commands + webhook endpoints.

---

## Verification Plan (Phase 1)
1. Update any assertions in the 20 test files that checked the old brand string `BeeloftMetric` or old plan prices (`285000`, `715000`, `2350000`, `7-day`).
2. Add assertion verifying `/docs` and `/changelog` canonical tags in `seo-canonical.test.ts` and new `plugins/voutio/` manifest JSON validity (zero hardcoded tokens, zero em dashes).
3. Run `.\node_modules\.bin\vue-tsc.cmd --noEmit` (exit `0`) + `.\node_modules\.bin\vite.cmd build` (exit `0`).
4. Run full Vitest suite across all **73** test files (`--maxWorkers=3 --testTimeout=20000`, exit `0`).
5. Verify zero stray `BeeloftMetric` strings in visible UI components (excluding intentional internal/cutover docs and backward-compat identifiers).
6. Check zero literal em dashes (`U+2014`) in diff.
7. Only after approval: commit, `git push origin main`, `npx wrangler deploy`, and verify live `/`, `/pricing`, `/docs`, `/changelog`, `/mcp`, `/api/v2/openapi.json`.
