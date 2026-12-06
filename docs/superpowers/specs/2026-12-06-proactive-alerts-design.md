# Proactive Viral, Drop & Health Alerts (Paket C) Design Spec

**Date:** 2026-12-06
**Target Audience:** Brand & UMKM owners who cannot check analytics every day and need immediate alerts when a post goes viral, reach drops sharply, posting stops, or an OAuth connection breaks.

---

## 1. Architecture & Data Model

### 1.1 Stored Brand Configuration (`server/types.ts` & `src/types/api.ts`)

Add optional fields on `Brand` (stored in workspace JSON, zero D1 schema migrations):

```ts
export interface BrandAlertConfig {
  enabled: boolean;
  viralBreakout: boolean;
  /** Multiplier above channel median (1.5 to 10, default 2.5). */
  viralMultiplier: number;
  reachDrop: boolean;
  syncHealth: boolean;
  /** Notify after N days with zero published non-story social posts; null disables. */
  postingGapDays: number | null;
  emailEnabled: boolean;
  /** Optional public https:// webhook URL (Slack, Discord, Telegram/WA bridge). */
  webhookUrl: string | null;
  updatedAt?: string;
}

// On Brand:
alertConfig?: BrandAlertConfig;
/** Deduplication ledger mapping deterministic alertKey -> emittedAt ISO (capped to latest 100). */
alertLedger?: Record<string, string>;
```

Default config when `brand.alertConfig` is absent:
`{ enabled: true, viralBreakout: true, viralMultiplier: 2.5, reachDrop: true, syncHealth: true, postingGapDays: 7, emailEnabled: false, webhookUrl: null }`.

### 1.2 Alert Evaluation Engine (`server/services/proactiveAlerts.ts`)

Pure, deterministic evaluator `evaluateBrandAlerts({ workspace, brand, postInventory, oauthCredentials, nowMs })`:
1. **Viral / Breakout Post (`viral:<postId>`)**:
   - Inspects non-story posts published within the last **72 hours** on connected channels.
   - Computes channel 30-day median score (`reach` -> `views` -> `interactions`) requiring at least **3 measured baseline posts** and `median >= 50` (prevents noisy alerts on brand-new accounts).
   - Fires when `postScore >= median * config.viralMultiplier` and `dedupeKey` not in `alertLedger`.
   - Actionable message: tells owner which post broke out (`3.4x median`), channel, and suggests replying to comments/DM or boosting while momentum is hot.
2. **Sharp Reach Drop (`drop:<network>:<isoWeek>`)**:
   - Compares the latest 3 measured days vs the preceding 7 measured days on each connected organic social channel.
   - Requires at least 3 measured days in the recent slice, 5 measured days in the baseline slice, and baseline daily avg `>= 100`.
   - Fires once per ISO week per channel when recent daily average drops by `>= 50%` vs baseline.
3. **OAuth / Sync Health (`health:<network>:<YYYY-MM-DD>`)**:
   - Checks OAuth credentials (`expiresAt` expired or expiring within 72h) and unverified connected social channels (`verified === false`).
   - Fires at most once per channel per day (`dedupeKey` includes `YYYY-MM-DD`).
4. **Posting Streak Gap (`gap:<isoWeek>`)**:
   - When `config.postingGapDays` is set (3 to 30 days) and the brand has >=1 connected social channel with historical posts, fires once per ISO week if zero non-story social posts were published in the last `postingGapDays` days.

### 1.3 Execution Points & Outbound Delivery

- **Automatic evaluation**: runs inside `scheduler.ts` Step 3.5 right after a background channel sync merges into `fresh.workspace`, and inside `POST /api/v2/brands/:blogId/sync` inside the same atomic `runAtomicUserMutation` (zero extra D1 writes!).
- **In-app notifications**: pushed to `fresh.workspace.notifications` (capped at 50, immediately visible in `AppShell.vue` top-bar Alerts drawer with unread badge).
- **Outbound delivery (`dispatchExternalAlerts`)**:
  - Runs best-effort after commit (never breaks sync if an external webhook/SMTP relay is slow).
  - **Email**: calls existing `sendTransactionalEmail` (`server/services/mailer.ts`) to the brand owner's email when `config.emailEnabled === true`.
  - **Webhook**: validates `config.webhookUrl` with `sanitizePublicHttpsUrl` right before sending (blocks private IPs, localhost, HTTP, metadata endpoints) and POSTs a clean JSON payload `{ source: 'BeeloftMetric', brandId, brandName, text, content, alerts }` compatible with Slack (`text`), Discord (`content`), and custom Telegram/WhatsApp bridges.

### 1.4 API Endpoints (`server/routes/productionCore.ts`)

- `GET /api/v2/brands/:blogId/alerts/config` -> returns effective `BrandAlertConfig` (owner/collaborator read access).
- `PUT /api/v2/brands/:blogId/alerts/config` -> RBAC `requireWrite: true`, validates multiplier (`1.5..10`), `postingGapDays` (`null` or integer `3..30`), and strictly validates `webhookUrl` with `sanitizePublicHttpsUrl` (`400` on private/HTTP/invalid URLs), saves atomically via `runAtomicUserMutation`.
- `POST /api/v2/brands/:blogId/alerts/test` -> RBAC `requireWrite: true`, rate-limited (`enforceRateLimit` max 5/min), creates 1 test notification in `workspace.notifications` and attempts configured email/webhook delivery, returning `{ inApp: true, emailSent, webhookStatus, webhookError }`.

---

## 2. Frontend UX (`src/views/app/UserSettingsView.vue`)

Inside Tab 4 (**Notifications**), below existing Account Alert Preferences, add a dedicated **Proactive Brand Alerts** card scoped to the currently active brand (`store.activeBrand`):
- Master enable toggle + individual toggles for **Viral Breakout** (with multiplier selector `2x / 2.5x / 3x / 4x`), **Sharp Reach Drop**, **OAuth & Sync Health**, and **Posting Gap reminder** (`Off / 3d / 5d / 7d / 14d`).
- Delivery channel controls: **Email alerts** toggle + **Webhook URL (HTTPS)** input with helper text (`Slack, Discord, or Telegram/WhatsApp webhook bridge`).
- **Save brand alerts** and **Send test alert** buttons with clear success/error feedback banners.

---

## 3. Verification & Automated Tests

1. `server/__tests__/proactive-alerts.test.ts`:
   - `PUT /alerts/config`: validates multiplier/gap bounds, blocks SSRF/non-HTTPS webhook URLs (`400` for `http://`, `http://127.0.0.1`, `https://169.254.169.254`), persists atomically.
   - Alert evaluator: detects viral post (`>=2.5x` median with `>=3` baseline posts), detects `>=50%` reach drop, detects expiring OAuth token, detects posting gap, excludes 24h Stories, and deduplicates repeat evaluations via `alertLedger`.
   - Cron / Sync integration + `POST /alerts/test`: delivers in-app notification + verified outbound HTTPS webhook POST payload.
2. Full `npx vitest run` + `npm run build` (`vue-tsc --noEmit && vite build`).
