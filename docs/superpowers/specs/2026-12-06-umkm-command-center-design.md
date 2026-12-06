# UMKM Command Center (Paket A) Design Spec

**Date:** 2026-12-06
**Target Audience:** Brand & UMKM (1-5 person teams running multi-channel social + optional website/SmartLink + Ads)
**Goal:** Turn `/evolution/brandSummary` and channel `Insights` from passive reporting dashboards into an instant daily decision engine: monthly goal pace tracking, data-grounded Weekly Action Brief, and 1-click remix/schedule handoff directly into `/planner`.

---

## 1. Architecture & Data Flow

To keep `/evolution/brandSummary` fast and within Cloudflare Workers/D1 budgets, Command Center data is computed server-side inside the existing `GET /api/v2/evolution/summary` flow when `network === 'brandSummary'` (reusing the already-loaded `workspace`, `brand`, and `postInventory` without adding a second HTTP round-trip or redundant D1 query).

### 1.1 Data Model (`server/types.ts` & `src/types/api.ts`)

Add optional monthly goal configuration directly on `Brand` (stored inside existing workspace JSON, requiring zero D1 table migrations):

```ts
export interface BrandMonthlyGoals {
  /** Target number of published social posts + reels in the current brand-local calendar month. */
  postsTarget: number | null;
  /** Target cumulative daily reach across connected channels in the current calendar month. */
  reachTarget: number | null;
  /** Target net new followers across connected channels in the current calendar month. */
  followersDeltaTarget: number | null;
  /** Optional target clicks (Website outbound + SmartLink clicks) when web/SmartLink is active. */
  clicksTarget: number | null;
  updatedAt?: string;
}
```

Add `commandCenter?: BrandCommandCenter` to `EvolutionSummaryResponse` (populated when `network === 'brandSummary'` and at least one channel is connected):

```ts
export type GoalPaceStatus = 'achieved' | 'on_track' | 'behind' | 'unset' | 'unavailable';

export interface GoalPaceItem {
  key: 'posts' | 'reach' | 'followersDelta' | 'clicks';
  label: string;
  target: number | null;
  actual: number | null;
  /** Expected value by today based on linear elapsed month progress (dayOfMonth / daysInMonth). */
  expectedByToday: number | null;
  /** 0..100+ percentage of target achieved; null when target unset or actual unavailable. */
  progressPct: number | null;
  status: GoalPaceStatus;
  /** Short honest note (e.g., "12 / 20 posts · 8 days left" or "No follower history yet"). */
  note: string;
}

export interface ActionBriefItem {
  id: string;
  priority: 'high' | 'medium' | 'positive';
  category: 'pace' | 'winner' | 'timing' | 'sync_health' | 'consistency';
  title: string;
  detail: string;
  /** Real measured evidence tag shown alongside the card (e.g., "n=4 posts", "2.8x median"). */
  evidence: string;
  /** Optional 1-click CTA pre-filled for /planner or /brands/connections. */
  cta:
    | {
        kind: 'planner';
        label: string;
        network: NetworkKey;
        /** Next upcoming optimal slot in brand local time (YYYY-MM-DDTHH:mm). */
        suggestedLocalTime?: string;
        /** Short structured remix prompt grounded in the real post/format. */
        aiPrompt: string;
        sourcePostId?: string;
      }
    | {
        kind: 'connections';
        label: string;
      }
    | null;
}

export interface BrandCommandCenter {
  monthLabel: string; // e.g., "December 2026"
  monthKey: string;   // e.g., "2026-12"
  dayOfMonth: number;
  daysInMonth: number;
  daysRemaining: number;
  goals: BrandMonthlyGoals;
  hasClickTracking: boolean;
  pace: GoalPaceItem[];
  /** 1 to 4 deterministic, data-backed weekly actions ordered by priority. */
  actionBrief: ActionBriefItem[];
  /** Next best upcoming posting slot derived from measured social posts, if sample exists. */
  nextBestSlot: {
    network: NetworkKey;
    dayLabel: string;
    hourRange: string;
    localDateTime: string; // YYYY-MM-DDTHH:mm in brand timezone
    sampleCount: number;
    avgScore: number;
    scoreUnit: 'reach' | 'views' | 'interactions';
  } | null;
}
```

### 1.2 Backend Service (`server/services/commandCenter.ts`)

Pure, deterministic computation module (easy to unit-test in isolation):

1. **Calendar-Month Pace Engine (`computeMonthBounds`, `evaluateGoalPace`)**:
   - Uses `brand.timezone` (via existing `localDateOf`) to determine current brand-local calendar month (`YYYY-MM-01` to today) and exact `daysInMonth` / `dayOfMonth` / `daysRemaining`.
   - Computes month-to-date actuals using the exact same canonical helpers as the rest of the app:
     - `posts`: `countPublicationsInRange(...)` / `selectPostsPublishedInWindow(...)` filtered to non-story social posts & reels published in the current month.
     - `reach`: sum of measured daily `reach` in the current month across organic social channels (`null` if zero measured days, never invented zero).
     - `followersDelta`: sum of net follower change in the current month across channels with >=2 measured observations (`null` if unobserved).
     - `clicks`: shown when `brand.connections.web.connected` or brand has SmartLinks; sum of measured clicks in the current month (`null` if unobserved).
   - Pace status rules:
     - `target === null || target <= 0` -> `'unset'`
     - `actual === null` -> `'unavailable'` (honest empty-vs-zero rule)
     - `actual >= target` -> `'achieved'`
     - `actual >= expectedByToday * 0.85` -> `'on_track'`
     - otherwise -> `'behind'`
2. **Deterministic Weekly Action Brief (`buildWeeklyActionBrief`)**:
   - Zero LLM calls during page load (zero latency, zero hallucinated numbers).
   - Evaluates up to 4 concrete, prioritized recommendations strictly from real data:
     - **Sync / Auth Health (`sync_health`)**: if any connected channel is unverified or has not synced in >24h -> CTA to Connections/Sync.
     - **Winning Content to Remix (`winner`)**: inspects top non-story post/reel in the last 30 days whose reach/views exceeds channel median (with explicit sample count & multiplier, e.g., `2.4x median · n=12 posts`) -> 1-click Planner CTA with pre-filled `aiPrompt` referencing its real format & hook + next best slot time.
     - **Goal Pace Push (`pace`)**: if monthly `posts` target is behind pace -> tells exact remaining posts needed per week (`"Need 3 posts/week to hit 20/month"`) + 1-click Planner CTA scheduled on the next best time slot.
     - **Best Time Opportunity (`timing`)**: highlights highest-avg slot with explicit sample size (`n=X posts`) + 1-click Planner CTA pre-filled to the next upcoming date/time of that exact weekday & hour block in `brand.timezone`.
     - **Consistency Gap (`consistency`)**: if zero posts published in the last 7 days on connected social channels -> suggests scheduling a fresh post in Planner.
3. **Next Best Slot Resolver (`computeNextUpcomingLocalSlot`)**:
   - Given `(dayOfWeek 0..6, hourBlock 0..5, nowMs, timeZone)`, returns the next future `YYYY-MM-DDTHH:mm` in `brand.timezone` (e.g. if best slot is `Sat 12:00-16:00`, picks next Saturday at `12:00`, or next week if already passed today).

### 1.3 Goals API Endpoint (`server/routes/productionCore.ts`)

- `PUT /api/v2/brands/:blogId/goals`
  - Auth + `resolveBrandAccess(repo, user, blogId, { requireWrite: true })` (respects collaborator RBAC).
  - Validates each field (`null` or finite integer `>= 1` and `<= 100_000_000`).
  - Saves atomically via `runAtomicUserMutation` (never overwrites concurrent Planner/Inbox/Sync edits).
  - Returns `{ data: BrandMonthlyGoals }`.

---

## 2. Frontend UX & Visual Integration

All new UI uses the existing **Liquid Glass** surface tokens and typography from `BrandSummaryPanel.vue` and `EvolutionDeepDive.vue` (desktop, mobile, and dark mode).

### 2.1 UMKM Command Center Strip in `BrandSummaryPanel.vue`

Placed cleanly **between the 4 KPI cards and the 2-column Trend/Channels row** in [BrandSummaryPanel.vue](file:///C:/Users/acer/.gemini/antigravity/scratch/beeloft-metric/src/components/analytics/BrandSummaryPanel.vue) as a compact 2-column grid (stacks to 1 column on mobile):

- **Left Card: Monthly Goal & Pace Tracker (`CommandCenterPanel.vue`)**
  - Header: month label (`December 2026 · 25 days left`) + compact **"Set targets"** button.
  - Inline lightweight target editor (toggled inside the card, no heavy page navigation) to save `postsTarget`, `reachTarget`, `followersDeltaTarget`, and (if tracking enabled) `clicksTarget` via `PUT /api/v2/brands/:blogId/goals`.
  - 3 (or 4) clean progress rows: label, `actual / target`, pill badge (`Achieved`, `On track`, `Behind`, `Set target`, or `No data yet`), slim progress bar, and concise one-line pace note.
  - If user has not set targets yet, shows a clean 1-line prompt + quick preset button (e.g., `"Apply starter UMKM targets: 16 posts · 10k reach · +200 followers"`) so first-time users get immediate value in 1 click without forcing fake data.

- **Right Card: Weekly Action Brief**
  - Up to 4 scannable action cards with priority dot, title, 1-sentence data-backed explanation, subtle evidence chip (`2.4x median`, `n=6 posts`), and a compact 1-click button (**"Schedule in Planner"** or **"Fix connection"**).

### 2.2 1-Click Remixer from Top Posts & Explore Insights

- In [BrandSummaryPanel.vue](file:///C:/Users/acer/.gemini/antigravity/scratch/beeloft-metric/src/components/analytics/BrandSummaryPanel.vue) Top Performing Content table: add a compact **"Remix"** button per row that jumps to `/planner` pre-filled with that post's network, next best slot time, and a remix AI prompt based on the post's real headline & format.
- In [ExploreInsightsPanel.vue](file:///C:/Users/acer/.gemini/antigravity/scratch/beeloft-metric/src/components/analytics/ExploreInsightsPanel.vue):
  - Best Time to Post summary bar: add **"Schedule on best slot"** CTA.
  - Top Breakout Outliers list: add compact **"Remix"** CTA per breakout post.

### 2.3 Planner Pre-fill Handoff (`PlannerView.vue`)

When `/planner` opens with query params (`compose=1`, `network`, `scheduledAt`, `aiPrompt`, optional `sourceNote`):
- Automatically opens the existing **Schedule New Post** modal (`openComposer()`).
- Pre-selects `postForm.networks` (when valid for composer), sets `postForm.scheduledAt` (if provided and valid `YYYY-MM-DDTHH:mm`), fills `aiPrompt`, and optionally adds a reference note in `postForm.notes`.
- Shows a crisp inline hint inside the composer: `"Pre-filled from your top analytics insight. Click Generate AI copy to draft a fresh hook or write your own."`
- Strips the one-shot `compose`, `network`, `scheduledAt`, `aiPrompt`, `sourceNote` query parameters via `router.replace` immediately after hydrating so reloading `/planner` will not loop-open the modal.
- Keeps AI invocation strictly **on-click** (using the existing `generateAiCopy()` button wired to `env.AI` / `aiAssistant.ts`).

---

## 3. Error Handling, Data Integrity & Testing

- **Honest metrics**: never fabricate `0` for unmeasured month-to-date reach or followers (`actual: null`, `status: 'unavailable'`).
- **Atomic writes**: `PUT /api/v2/brands/:blogId/goals` uses `runAtomicUserMutation` and enforces write permissions (`requireWrite: true`).
- **Input bounds**: reject negative, NaN, or absurd goal targets with HTTP `400`; sanitize/truncate remix query prompts to <=280 chars.
- **Automated tests**:
  1. Backend unit + API integration test (`server/__tests__/umkm-command-center.test.ts`):
     - `PUT /api/v2/brands/:blogId/goals` saves goals atomically, rejects invalid inputs (`400`), respects RBAC (`403` for read-only/unassigned collaborator).
     - `GET /api/v2/evolution/summary?network=brandSummary` returns accurate month-to-date `pace` (`achieved`, `on_track`, `behind`, `unset`, `unavailable`), excludes Stories from post pace/winner remix, computes deterministic `nextBestSlot`, and builds grounded `actionBrief` items with `planner` CTAs.
  2. Frontend helper unit tests (extending `src/components/analytics/__tests__/analytics.test.ts`):
     - Planner handoff query builder (`buildPlannerRemixQuery`) sanitizes/caps prompt length, picks valid composer networks, and passes clean `scheduledAt`.
  3. Full verification: `npx vitest run` (all suites passing) + `npm run build` (`vue-tsc --noEmit && vite build`).
