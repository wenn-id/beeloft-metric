# Voutio Domain Cutover & Billing Secrets Playbook

Zero-downtime cutover checklist once `voutio.app` (and optionally `voutio.com` as 301 redirect) is purchased.
Current production domain remains `https://beeloftmetric.biz.id` until this checklist is executed.

> Target runtime: Cloudflare Worker `beeloft-metric` + D1 database `beeloft-metric-db` (`fd4b7da2-d61e-4f8c-ac2e-d919a04d76b2`). Do **not** rename the Worker or D1 binding during domain cutover so zero migrations or downtime occur.

## 1. Cloudflare DNS & Redirects (~2 min)
1. Add `voutio.app` to Cloudflare DNS (update registrar nameservers).
2. Add Custom Domain or Worker route on `beeloft-metric` for `voutio.app/*` and `www.voutio.app/*`.
   - `worker/index.ts` already redirects `www.<canonicalHost>` -> apex with `301` once `PUBLIC_APP_URL` is updated.
3. Keep `beeloftmetric.biz.id/*` and `www.beeloftmetric.biz.id/*` attached with a Cloudflare **Redirect Rule** (`301 Permanent Redirect`) forwarding `https://beeloftmetric.biz.id/<path>?<query>` -> `https://voutio.app/<path>?<query>` (preserve query string so existing OAuth links, SmartLinks, and bookmarks keep working).
   - Keep OAuth callback exemption only during the brief window while updating provider consoles in Step 4.
4. If `voutio.com` is also registered, point it to Cloudflare and add a `301` Redirect Rule to `https://voutio.app`.

## 2. Repository Brand Origin Update (~2 min)
Update the default origin string `https://beeloftmetric.biz.id` -> `https://voutio.app` in:
- `wrangler.toml`:
  - `PUBLIC_APP_URL = "https://voutio.app"`
  - `MEDIA_SERVER_URL = "https://media.voutio.app"` (plus add `A` record `media.voutio.app -> 129.225.10.54` DNS-only and a matching `media.voutio.app` block in `/etc/caddy/Caddyfile` on the Oracle VPS alongside `media.beeloftmetric.biz.id` so legacy links stay alive)
  - Add/update `routes` patterns for `voutio.app/*` and `www.voutio.app/*`
- `server/config/brand.ts`: `DEFAULT_PUBLIC_URL`, `DEFAULT_FROM_EMAIL` (`no-reply@voutio.app`), `DEFAULT_SUPPORT_EMAIL` (`support@voutio.app`)
- `server/security/authGuard.ts`: add/switch allowed production origins (`https://voutio.app`, `https://www.voutio.app`) and fallback origin
- `server/workspaceTemplate.ts`, `server/routes/productionCore.ts`, `server/services/openApiSpec.ts`, `server/services/reportExport.ts`, `server/services/socialTransport.ts`: fallback origin strings (`https://beeloftmetric.biz.id` -> `https://voutio.app`)
- `src/config/brand.ts`: `DEFAULT_PUBLIC_URL`, `DEFAULT_SUPPORT_EMAIL`
- `index.html`: canonical/OG/Twitter URLs
- `public/sitemap.xml` and `public/robots.txt`
- `plugins/voutio/plugin.json`, `plugins/voutio/mcp_config.json`, `plugins/voutio/.mcp.json`, `plugins/voutio/README.md`, `plugins/voutio/skills/voutio/SKILL.md`

## 3. Transactional Email via Resend (~3 min)
1. In Resend Dashboard -> **Domains**, add `voutio.app` and create the DNS records Resend provides (SPF TXT, DKIM TXT/CNAME, MX for bounce return-path).
2. Add a baseline DMARC TXT record on `_dmarc.voutio.app`:
   ```text
   v=DMARC1; p=none; rua=mailto:postmaster@voutio.app
   ```
3. Once Resend shows `Verified`, update the Worker secret (PowerShell):
   ```powershell
   npx wrangler secret put EMAIL_FROM
   # Enter: no-reply@voutio.app
   ```
   - `parseSenderAddress()` in `server/services/mailer.ts` automatically formats this as `Voutio <no-reply@voutio.app>` and rejects malformed values.

## 4. OAuth Callback URLs & Social Webhooks (~3 min)
Add the new callback URI pattern `https://voutio.app/api/v2/oauth/<network>/callback` alongside the legacy URI in each developer console, then remove the legacy URI after confirming logins:
- **Meta (Facebook & Instagram):**
  - `https://voutio.app/api/v2/oauth/instagram/callback`
  - `https://voutio.app/api/v2/oauth/facebook/callback`
  - Webhook: `https://voutio.app/api/v2/webhooks/instagram` and `.../facebook`
- **Threads:**
  - `https://voutio.app/api/v2/oauth/threads/callback`
- **TikTok:**
  - `https://voutio.app/api/v2/oauth/tiktok/callback`
- **Google (YouTube, Google Business Profile, Google Ads):**
  - `https://voutio.app/api/v2/oauth/youtube/callback`
  - `https://voutio.app/api/v2/oauth/gbp/callback`
  - `https://voutio.app/api/v2/oauth/google_ads/callback`
- Update any other connected provider (`linkedin`, `twitter`, `pinterest`, `twitch`, `meta_ads`, `tiktok_ads`) with the same `/api/v2/oauth/<network>/callback` path shown dynamically in the app OAuth setup modal.

## 5. Production Billing Secrets (Stripe USD + Midtrans IDR)
Currently **not set** in Cloudflare Worker secrets (verified via `npx wrangler secret list`). Configure them sequentially when ready to enable live checkout:

### Stripe (USD global plans: Creator $5, Growth $19, Agency $59)
```powershell
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
```
Register Stripe webhook endpoint:
- `https://beeloftmetric.biz.id/api/v2/webhooks/billing/stripe` (or `https://voutio.app/api/v2/webhooks/billing/stripe` after cutover)

### Midtrans (IDR local QRIS/VA plans: Creator Rp49.000, Growth Rp199.000, Agency Rp649.000)
```powershell
npx wrangler secret put MIDTRANS_SERVER_KEY
npx wrangler secret put MIDTRANS_IS_PRODUCTION
# Set MIDTRANS_IS_PRODUCTION to "true" for live Midtrans, "false" for sandbox
```
Register Midtrans Payment Notification URL:
- `https://beeloftmetric.biz.id/api/v2/webhooks/billing/midtrans` (or `https://voutio.app/api/v2/webhooks/billing/midtrans` after cutover)

> Run `wrangler` commands sequentially (not in parallel) to avoid transient Cloudflare OAuth token refresh collisions.

## 6. Deploy & Smoke Check
```powershell
.\node_modules\.bin\vue-tsc.cmd --noEmit
.\node_modules\.bin\vite.cmd build
.\node_modules\.bin\vitest.cmd run --maxWorkers=3 --testTimeout=20000
npx wrangler deploy
```
Verify:
1. `https://voutio.app/` -> `200`, canonical `https://voutio.app/`
2. `https://www.voutio.app/pricing` -> `301` -> `https://voutio.app/pricing`
3. `https://beeloftmetric.biz.id/docs` -> `301` -> `https://voutio.app/docs`
4. `https://voutio.app/mcp` -> `200`, `server.name === "voutio"`
5. `https://voutio.app/api/v2/openapi.json` -> `200`
6. Trigger `/login` -> **Forgot password** and confirm Resend logs `200` from `Voutio <no-reply@voutio.app>`.
