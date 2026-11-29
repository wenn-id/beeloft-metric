# BeeloftMetric

Production multi-tenant social analytics, publishing calendar, 3D real-time web telemetry, Comment-to-DM automation, Unified Inbox, SmartLinks (`/bio/:slug`), and first-party web attribution platform engineered for Cloudflare Edge (`https://beeloftmetric.biz.id`).

## Production Stack

- **Frontend (`src/`)**: Vue 3 + Vite (lazy-loaded route chunks) + Pinia + Vue Router + Three.js (`Warm Tactile Studio + 3D Precision Objects` visual system with Light Alabaster & Dark Obsidian themes, `OrbitalHeroScene`, `RealtimeGlobe3D`, `DeviceStage3D`, magnetic SVG charts, and `Ctrl+K` Command Palette).
- **Cloudflare Edge Runtime (`worker/index.ts`, `functions/`)**:
  - **Cloudflare Workers + Static Assets** (`wrangler.toml`) sharing a cached universal route matcher (`server/cloudflare/edgeRouter.ts`) with HTTP security headers (`HSTS`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options`) and allowlisted CORS.
  - **Cloudflare D1 (`DB`)**: Relational SQLite schema (`migrations/0001_production_schema.sql`, `migrations/0002_hardening_sequences_and_ratelimits.sql`) with atomic ID sequences, edge rate-limit buckets, multi-user workspace isolation, global `/bio/:slug` SmartLink index, and real-time `web_events` SQL aggregation.
  - **Cloudflare R2 (`MEDIA_BUCKET`)**: Binary image and video uploads (`POST /api/v2/media/upload`, `GET /api/v2/media/:id`) with D1 fallback for assets up to 1.5 MB.
  - **Cloudflare Cron Triggers (`*/5 * * * *`)**: Background scheduler (`server/jobs/scheduler.ts`) publishing due `SCHEDULED` posts, expiring 7-day trials, and pruning expired sessions/tokens and aged `web_events`.
  - **Cloudflare Workers AI / Gemini / OpenAI**: Rate-limited natural language post drafting (`POST /api/v2/integrations/ai/natural-language-scheduling`).
- **Security, Reports, OAuth2, Email & Billing**:
  - `PBKDF2-SHA256` (100,000 iterations) salted password hashing, `HttpOnly; Secure; SameSite=Lax` session cookies (`_bm_session`), `X-Mc-Auth` API tokens, RFC 6238 `TOTP` 2FA, IP/user rate limits, URL scheme sanitization, and `ROLE_ADMIN` Backoffice controls.
  - Automatic 7-day `STARTER` free trial for new non-admin signups, unlimited lifetime entitlements for `ROLE_ADMIN`, pure-TypeScript binary PDF 1.4 exports (`GET /api/v2/reports/:id/download`), and RFC 4180 CSV analytics exports (`GET /api/v2/evolution/export.csv`).
  - OAuth2 authorization, token auto-refresh, live metric sync (`POST /api/v2/brands/:blogId/sync`), and fail-closed HMAC webhook ingestion (`/api/v2/webhooks/:network`).
  - Transactional email via Resend, MailChannels, or webhook relay (`server/services/mailer.ts`) + Midtrans Snap (IDR) and Stripe Checkout (USD) billing (`server/services/billing.ts`).

## Deploy to `beeloftmetric.biz.id` (Cloudflare)

```bash
npx wrangler login
npm run cf:deploy
```

Apply hardening D1 migration to remote database:

```bash
npx wrangler d1 execute beeloft-metric-db --remote --file=migrations/0002_hardening_sequences_and_ratelimits.sql
```

See [CLOUDFLARE_DEPLOY.md](./CLOUDFLARE_DEPLOY.md) for optional OAuth2, Resend/SMTP, AI, and Midtrans/Stripe secret setup via `npx wrangler secret put`.

## Local Development & Testing

```bash
npm install
npm run dev
npm test
npm run build
```
