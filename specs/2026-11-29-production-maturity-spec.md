# BeeloftMetric Production Maturity & Hardening Spec

## Scope
Harden `beeloft-metric` (`https://beeloftmetric.biz.id`) from single-operator readiness to multi-tenant public production maturity across security, Cloudflare D1 scale, real report exports, OAuth2 token lifecycle, operator Backoffice controls, frontend bundle performance, and SEO/PWA metadata.

## Architecture Changes
1. **D1 Performance, Atomic Sequences & Retention (`server/storage/d1Repository.ts`, `migrations/0002_hardening_sequences_and_ratelimits.sql`)**:
   - Memoize `ensureReady()` per `D1Database` binding via `WeakSet` so schema DDL executes once per Worker isolate instead of every HTTP request.
   - Replace `SELECT MAX(...) + 1` with atomic SQLite `id_sequences` (`UPDATE ... RETURNING`) for `user_id` and `blog_id`.
   - Replace 2,000-row memory scan on every tracker hit with `SELECT COUNT(DISTINCT visitor_id)` (`countUniqueVisitorsSince`).
   - Add atomic SQLite `rate_limits` bucket checks (`checkRateLimit`) and automated Cron retention cleanup (`pruneExpiredRecords`) for expired sessions, password resets, OAuth states, rate-limit buckets, and 90-day-old web events.
2. **Edge Security, Caching & Tenant Isolation (`server/cloudflare/edgeRouter.ts`, `worker/index.ts`, `server/services/oauthAndSocial.ts`, `server/routes/productionExtras.ts`, `server/routes/productionCore.ts`)**:
   - Compile and cache the `EdgeRouteMatcher` route table once at module scope instead of registering ~90 routes per request.
   - Attach production security headers (`Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options`) and strict CORS origin allowlisting for credentialed API requests.
   - Enforce fail-closed HMAC verification on social webhooks when secrets are absent.
   - Enforce IP/user rate limits on auth (`login`, `register`, `forgot-password`) and AI caption endpoints.
   - Scope manual `POST /api/v2/planner/run-scheduler` to the caller's own `userId` unless `ROLE_ADMIN`.
   - Validate SmartLink button URLs to allow only safe schemes (`https:`, `http:`, `mailto:`, `tel:`) on both server and client.
3. **Product Maturity (`server/services/reportExport.ts`, `server/services/oauthAndSocial.ts`, `server/services/billing.ts`, `BackofficeView.vue`)**:
   - Pure TypeScript PDF 1.4 binary export for `GET /api/v2/reports/:id/download` + RFC 4180 CSV analytics export (`GET /api/v2/evolution/export.csv`).
   - Automatic OAuth2 access token refresh (`ensureFreshOAuthCredential`) for Google/YouTube, X, and TikTok + manual/live metric sync endpoint (`POST /api/v2/brands/:blogId/sync`).
   - Preserve `ADMIN` unlimited entitlements in `activatePaidPlan` and add Backoffice controls to update user plan/status/role and toggle coupons.
4. **Frontend Speed, SEO & PWA (`src/router/index.ts`, `src/services/api.ts`, `index.html`, `public/*`)**:
   - Lazy-load all workspace/secondary Vue routes and dynamically import `browserApi.ts` only for GitHub Pages static mode.
   - Add SVG favicon, Open Graph & Twitter metadata, `manifest.webmanifest`, `robots.txt`, `sitemap.xml`, and per-route `document.title`.
