# Cross-Channel Mirror Comparison & Content Pillar Intelligence (Paket B) Design Spec

**Date:** 2026-12-06
**Target Audience:** Brand & UMKM teams publishing/mirroring content across Instagram, Facebook Page, TikTok, YouTube, X, LinkedIn, and Threads.
**Goal:** Give UMKM teams two capabilities almost no social analytics tool provides out of the box:
1. **Cross-Channel Mirror Comparison**: automatically pair the same post/video published across multiple channels (e.g. IG Reels vs FB Reels vs TikTok) and compare measured performance side by side.
2. **Content Pillar Intelligence**: measure which content *topics* (Education, Promo, Social Proof, Behind the Scenes, Community, or custom brand pillars) actually drive reach and engagement, with 1-click manual re-tagging and 1-click Planner remix.

---

## 1. Architecture & Data Model

Computed server-side inside `GET /api/v2/evolution/summary` when `network === 'brandSummary'`, reusing the already-loaded `workspace`, `brand`, and `postInventory` (zero extra HTTP requests or D1 queries on load).

### 1.1 Stored Brand Configuration (`server/types.ts` & `src/types/api.ts`)

Add optional fields on `Brand` (stored in existing workspace JSON, zero D1 schema migrations):

```ts
export interface ContentPillarRule {
  id: string;
  label: string;
  /** Case-insensitive keywords or #hashtags matched against post caption/title. */
  keywords: string[];
  color?: string;
}

// On Brand:
contentPillars?: ContentPillarRule[];
/** Manual pillar override keyed by post id or providerPostId -> pillarId. */
postPillarOverrides?: Record<string, string>;
```

Default starter UMKM pillars (used when `brand.contentPillars` is not yet customized; bilingual Indonesian + English keywords):
- `education` ("Education & Tips"): `tips`, `cara`, `tutorial`, `panduan`, `belajar`, `edukasi`, `guide`, `how to`, `kenapa`, `fakta`, `trik`, `langkah`, `rahasia`
- `promo` ("Promo & Offer"): `promo`, `diskon`, `sale`, `voucher`, `gratis`, `order`, `beli`, `harga`, `paket`, `flash`, `checkout`, `keranjang`, `link di bio`, `pesan`, `terbatas`
- `proof` ("Social Proof"): `testimoni`, `review`, `ulasan`, `pelanggan`, `customer`, `client`, `klien`, `hasil`, `before`, `after`, `terjual`, `sold`, `terbukti`, `feedback`
- `bts` ("Behind the Scenes"): `behind`, `bts`, `proses`, `produksi`, `tim`, `team`, `packing`, `dapur`, `hari ini`, `vlog`, `cerita`, `story`, `daily`, `rutinitas`
- `community` ("Community & Engagement"): `tanya`, `komen`, `comment`, `pilih`, `vote`, `poll`, `giveaway`, `kuis`, `quiz`, `menurut`, `setuju`, `share`, `tag teman`

### 1.2 Response Types (`BrandContentIntelligence`)

```ts
export interface ContentPillarSummary {
  id: string;
  label: string;
  color: string;
  postsCount: number;
  sharePct: number;
  measuredCount: number;
  avgReach: number | null;
  avgViews: number | null;
  avgEngagementRate: number | null;
  liftVsMedianPct: number | null;
  smallSample: boolean;
}

export interface MirrorChannelEntry {
  postId: string;
  network: NetworkKey;
  networkLabel: string;
  format: string;
  publishedAt: string;
  permalink: string | null;
  reach: number | null;
  views: number | null;
  interactions: number | null;
  engagementRate: number | null;
}

export interface CrossChannelMirrorGroup {
  groupId: string;
  headline: string;
  pillarId: string;
  pillarLabel: string;
  matchBasis: 'planner' | 'caption_similarity';
  similarityPct: number;
  publishedDate: string;
  winnerNetwork: NetworkKey | null;
  winnerMetric: 'reach' | 'views' | 'interactions' | null;
  winnerRatio: number | null;
  channels: MirrorChannelEntry[];
}

export interface MirrorPlatformScore {
  network: NetworkKey;
  networkLabel: string;
  appearances: number;
  wins: number;
  avgReach: number | null;
  avgViews: number | null;
}

export interface BrandContentIntelligence {
  pillarsConfigured: ContentPillarRule[];
  isDefaultPillars: boolean;
  totalClassifiedPosts: number;
  medianScore: number | null;
  scoreUnit: 'reach' | 'views' | 'interactions';
  pillars: ContentPillarSummary[];
  topPillar: { id: string; label: string; postsCount: number; liftVsMedianPct: number | null } | null;
  postPillars: Record<string, { pillarId: string; pillarLabel: string; source: 'manual' | 'auto' | 'uncategorized' }>;
  mirrors: CrossChannelMirrorGroup[];
  mirrorScoreboard: MirrorPlatformScore[];
}
```

### 1.3 Backend Service (`server/services/contentIntelligence.ts`)

Pure, deterministic computation:
1. **Pillar Classification (`classifyPostPillar`)**:
   - Checks `brand.postPillarOverrides[row.id]` (and `providerPostId` fallback) first -> `source: 'manual'`.
   - Otherwise scores each `ContentPillarRule` by matching normalized lowercase caption/title against `rule.keywords` (whole-word/phrase or hashtag match); highest hit count wins -> `source: 'auto'`.
   - If zero keywords match -> `{ pillarId: 'uncategorized', pillarLabel: 'Uncategorized', source: 'uncategorized' }`.
2. **Pillar Aggregation (`buildPillarBreakdown`)**:
   - Excludes 24h Stories (`inferContentKind(row) !== 'story'`).
   - Uses channel-consistent score basis (`reach` -> `views` -> `interactions`), computes honest `avgReach`, `avgViews`, `avgEngagementRate` only over non-null measured rows, computes `liftVsMedianPct` vs overall median, flags `smallSample: measuredCount < 3`.
3. **Cross-Channel Mirror Matcher (`buildCrossChannelMirrors`)**:
   - Excludes 24h Stories.
   - Step A: group by exact `plannerPostId` when spanning >=2 distinct `network`s (`matchBasis: 'planner'`, `similarityPct: 100`).
   - Step B: for remaining ungrouped posts across distinct networks, normalize caption (strip URLs, `#hashtags`, punctuation, emojis -> lowercase word tokens of length >=2). Pair posts published within **72 hours** (`259,200,000 ms`) when both have >=3 meaningful tokens and Jaccard token similarity >= **0.55** (transitive union within 1 post per network per group so 2 posts from the same network never collide into one mirror group).
   - Winner selection: strictly compares channels on a shared measured metric (`reach` if >=2 channels measured reach, else `views`, else `interactions`). Never treats `null` as `0`. Computes `winnerRatio` (`topValue / secondValue`, rounded to 1 decimal, when `secondValue > 0`).

### 1.4 Write Endpoints (`server/routes/productionCore.ts`)

1. `PUT /api/v2/brands/:blogId/pillars`
   - Auth + `resolveBrandAccess(..., { requireWrite: true })`.
   - Validates 1 to 12 rules, unique non-empty ids/labels (<=40 chars), 1 to 30 keywords each (<=40 chars).
   - Saves atomically via `runAtomicUserMutation`.
2. `PUT /api/v2/brands/:blogId/pillars/override`
   - Body: `{ postId: string; pillarId: string | null }`.
   - Validates `postId` (non-empty <=140 chars) and `pillarId` (`null` clears override; otherwise must exist in active pillar rules or `'uncategorized'`).
   - Saves atomically via `runAtomicUserMutation` (capped at 500 most recent overrides per brand to keep workspace JSON lean).

---

## 2. Frontend UX & Visual Integration

### 2.1 `ContentIntelligencePanel.vue` (inside `BrandSummaryPanel.vue`)

Compact 2-column Liquid Glass grid placed between the Trend/Channels row and Top Performing Posts (1 column on mobile, full dark mode):

- **Left Card: Content Pillars**
  - Ranked pillar rows showing color dot, label, `n=X posts (Y%)`, slim distribution bar, Avg Reach / ER, and lift badge (`+38%` / `-12%`, noting small sample when `n < 3`).
  - Inline **"Customize pillars"** editor (add/edit/remove pillar keywords or reset to UMKM defaults -> `PUT /api/v2/brands/:blogId/pillars`).
  - 1-click **"Remix winning pillar"** CTA opening `/planner` pre-filled with the winning pillar's topic + next best slot.

- **Right Card: Cross-Channel Mirror Comparison**
  - Compact platform scoreboard pills at top (e.g. `Instagram: 5/7 wins · Facebook: 2/7 wins`).
  - Side-by-side comparison cards for up to 5 recent mirrored posts (expandable toggle if >5), showing headline, match badge (`Planner` or `Auto 86%`), pillar badge, winner tag (`Instagram 3.1x reach`), and per-channel reach/views/ER rows with direct permalink links.
  - Honest empty state when no cross-channel mirrored posts exist in the selected window.

### 2.2 Inline Pillar Re-tagging on Top Performing Posts (`BrandSummaryPanel.vue`)

- Add a compact **Pillar** column in the Top Performing Posts table displaying a clean inline `<select>` styled as a pill so users can change any post's pillar in 1 click (calls `PUT /api/v2/brands/:blogId/pillars/override` and refreshes summary).

---

## 3. Verification & Automated Tests

1. `server/__tests__/content-intelligence.test.ts`:
   - `PUT /api/v2/brands/:blogId/pillars` and `/pillars/override`: validation (`400`), auth (`401`), atomic persistence, clearing override.
   - `GET /api/v2/evolution/summary?network=brandSummary`:
     - Auto-classifies bilingual Indonesian/English UMKM posts into pillars, honors manual override, excludes 24h Stories.
     - Pairs mirrored posts via both `plannerPostId` and `caption_similarity` (within 72h, ignoring hashtags/URLs), refuses to pair short/empty captions or posts >72h apart, computes honest `winnerNetwork` & `winnerRatio` without treating `null` as `0`.
2. Full `npx vitest run` + `npm run build` (`vue-tsc --noEmit && vite build`).
