# Evolution Deep-Dive Analytics Design (Metricool Parity + Power Layer)

Date: 2026-12-04
Repository: `wenn-id/beeloft-metric`
Split Strategy: Contract-First Parallel Split (Track A Backend vs Track B Frontend, zero file overlap)

## 1. Goal

Upgrade BeeloftMetric channel analytics (`EvolutionView`) to match and surpass Metricool's depth across Instagram, Facebook Page, TikTok, and all connected social channels while preserving 100% of BeeloftMetric's audit-verified metric integrity:
- Never fabricate zero values or proxy metrics when a provider does not measure a field (`null` = unmeasured).
- Permanently archive expiring Stories in D1 `post_inventory` so 30-90 day story performance survives Meta's 24-hour expiry.
- Provide no artificial 30-day paywall or watermark restrictions.
- Add an automated statistical **Explore Insights** engine (Best Posting Time Heatmap, Format Lift, Video/Reel Duration Sweet Spot, Auto-Hashtag Lift, and Outlier Detection).

## 2. Endpoint Contract

### `GET /api/v2/evolution/deep-dive`

Query parameters:
- `blogId` (required): target brand ID
- `network` (required): single channel `NetworkKey` (e.g. `instagram`, `facebook`, `tiktok`, `youtube`, `threads`, `twitter`, `bluesky`, `linkedin`, `twitch`)
- `days` (optional, default `30`): integer `1..365` (UI presets: `7`, `14`, `30`, `60`, `90`)
- `dateFrom` / `dateTo` (optional `YYYY-MM-DD`): custom inclusive reporting window (parsed via `resolveReportingInterval`)
- `compare` (optional): `'none' | 'previous'` (default `'previous'`) or explicit `compareFrom` & `compareTo` (`YYYY-MM-DD`)
- `accountId` (optional): filter to a specific historical/current provider account

Response: `{ data: EvolutionDeepDiveData }` (exact TypeScript contract locked in `server/types.ts` and `src/types/api.ts`).

### Core Payload Sections (`EvolutionDeepDiveData`)
1. `sections: EvolutionDeepDiveSectionKey[]`: ordered jump-nav sections relevant to the channel (`'community' | 'demographics' | 'account' | 'posts' | 'reels' | 'stories' | 'collabs' | 'hashtags' | 'competitors'`).
2. `community`:
   - KPIs: `followers`, `following`, `followersDelta`, `acquired`, `lost`, `totalContent`, `postsCount`, `reelsCount`, `storiesCount`
   - Derived cadence: `dailyFollowers`, `followersPerPost`, `dailyPosts`, `postsPerWeek`
   - `dailySeries`: per-day `{ date, followers, followersObserved, acquired, lost, postsCount, reelsCount, storiesCount }`
3. `demographics`:
   - `available: boolean`, `observedAt: string | null`, `reason: string | null`
   - `gender`, `age`, `countries`, `cities`: each `Array<{ label: string; value: number; pct: number }>`
4. `accountActivity`:
   - `available: boolean`, `reason: string | null`
   - `profileViews`, `websiteClicks`, `pageVisits`, `dailySeries`
5. `contentGroups`: `{ posts, reels, stories, collabs }` (each an `EvolutionContentGroup` or `null` when not applicable to the channel):
   - `summary`: `{ count, views, impressions, reach, avgReachPerItem, interactions, engagementRate }`
   - `interactions`: `{ likes, comments, saved, shares, reposts, clicks, replies }`
   - `cadence`: `{ dailyLikes, likesPerItem, dailyComments, commentsPerItem, dailyItems }`
   - `typeBreakdown`: `Array<{ label: string; count: number; pct: number }>` (e.g. Carousel, Image, Video, Album)
   - `dailySeries`: per-day `{ date, count, views, impressions, reach, avgReach, interactions, engagementRate, likes, comments, saved, shares, clicks }`
   - `items: EvolutionPostRow[]`: full per-item metrics including `thumbnailUrl`, `permalink`, `contentKind`, `likes`, `comments`, `shares`, `saved`, `reposts`, `clicks`, `avgWatchTimeSec`, `totalWatchTimeSec`, `durationSec`, `retentionPct`, `tapsBack`, `tapsForward`, `exits`, `replies`, `collaboratorHandle`.
6. `autoHashtags: EvolutionAutoHashtagRow[]`:
   - Automatically extracted from captions/titles of all items in the period: `{ hashtag, postsCount, views, impressions, reach, likes, comments, shares, avgEngagementRate }`.
7. `compare: EvolutionCompareSummary | null`:
   - `{ dateFrom, dateTo, metrics: Record<'impressions' | 'reach' | 'interactions' | 'followers' | 'contentCount', { current: number | null; previous: number | null; deltaPct: number | null }> }`.
8. `exploreInsights: EvolutionExploreInsights`:
   - `bestTimeHeatmap`: 7 days x 6 four-hour blocks with average reach/views and sample size (`count`)
   - `formatWinners`: ranked comparison of content formats (`REEL`, `CAROUSEL`, `IMAGE`, `VIDEO`, `STORY`) with `avgReach`, `avgViews`, `avgEngagementRate`, `liftPct` vs channel median
   - `durationSweetSpot`: duration buckets (`<15s`, `15-30s`, `30-60s`, `60s+`) for video/reel channels
   - `hashtagLift`: top hashtags ranked by lift `%` over channel median views/reach (minimum 2 posts when available)
   - `outliers`: `{ top: EvolutionInsightOutlier[]; underperforming: EvolutionInsightOutlier[] }` with multiplier vs median and concise factual reason.

## 3. File Ownership & Zero-Conflict Parallel Split

### Step 0 (Locked on `main` before parallel work)
- `docs/superpowers/specs/2026-12-04-evolution-deep-dive-design.md`
- `server/types.ts`
- `src/types/api.ts`

### Track A: Backend & Importers (Antigravity, `server/` only)
- `server/services/socialSync.ts`:
  - Instagram: fetch `thumbnail_url`, `media_url`, `permalink`, `media_type`, `media_product_type`, `follows_count`, `follows_and_unfollows` (daily acquired/lost), `follower_demographics` (age, gender, country, city), `profile_views` + `website_clicks`, per-post/reel insights (`reach`, `views`, `saved`, `shares`, `likes`, `comments`, `ig_reels_avg_watch_time`, `ig_reels_video_view_total_time`), and `/stories` with story insights (`reach`, `views`, `replies`, `taps_back`, `taps_forward`, `exits`) archived permanently into D1 `post_inventory`.
  - Facebook Page: fetch `full_picture`, `permalink_url`, `attachments` type, `page_fan_adds_unique` / `page_fan_removes_unique`, `page_views_total`, `page_fans_country` / `page_fans_city`, post reactions/comments/shares/clicks, and Page Reels (`/video_reels`) when permitted.
  - TikTok: fetch `cover_image_url`, `share_url`, `duration`, `like_count`, `comment_count`, `share_count`, `view_count`, and `following_count`.
- `server/services/contentInsights.ts`: pure analytics engine building `EvolutionDeepDiveData` (community, demographics, accountActivity, contentGroups, autoHashtags, compare, exploreInsights).
- `server/routes/productionCore.ts`: register `GET /api/v2/evolution/deep-dive`.
- `server/__tests__/evolution-deep-dive.test.ts`: comprehensive unit + integration tests (Memory + D1).

### Track B: Frontend UI & Interactive Analytics Components (Codex, `src/` only)
- `src/components/analytics/SectionJumpBar.vue`: sticky section jump bar (`Community | Demographics | Account | Posts | Reels | Stories | Collabs | Hashtags | Competitors`) with smooth scroll and active section highlight.
- `src/components/analytics/InteractiveComboChart.vue`: toggleable KPI metric pills + dual-axis SVG line & stacked content bar chart + hover day tooltip + optional comparison period badge.
- `src/components/analytics/DemographicsPanel.vue`: Gender donut, Age bar chart, Followers by Country donut, Followers by City ranked table, with `View table` / `View chart` toggle and honest unavailable state when provider returns no demographics.
- `src/components/analytics/ContentSectionBlock.vue`: reusable deep-dive block for Posts, Reels, Stories, and Collabs (Summary combo chart, Interactions combo chart, cadence cards, Format Types donut, searchable/sortable/paginated table with thumbnail preview, column picker popover, and CSV export).
- `src/components/analytics/AutoHashtagsTable.vue`: searchable, sortable, paginated, CSV-exportable table of auto-extracted hashtags.
- `src/components/analytics/ExploreInsightsPanel.vue`: Best Posting Time Heatmap, Format Winners lift cards, Video Duration Sweet Spot chart, Top Hashtag Lift list, and Outliers (Winners vs Underperformers).
- `src/views/app/EvolutionView.vue`: wire `GET /api/v2/evolution/deep-dive` for single-channel social views, add `60d` / `90d` presets and `Compare Period` selector, preserve existing `Brand Summary`, `Website & Blog`, `Real-Time Web`, `Competitors`, and `Hashtag Tracker` views intact, and handle graceful loading/fallback states while preserving the existing BeeloftMetric design tokens (light + dark mode, responsive mobile layout, accessible keyboard navigation).

## 4. Verification Criteria
- Track A: `npx vitest run` (all existing + new `evolution-deep-dive.test.ts` pass on Memory & D1), `npm run build` passes with 0 errors.
- Track B: `npm run build` (`vue-tsc --noEmit && vite build`) passes with 0 errors, zero horizontal overflow on mobile, all `null` metrics render cleanly as unavailable dashes (never `NaN` or fake `0`), and `EvolutionView.vue` degrades gracefully if `/api/v2/evolution/deep-dive` is unavailable or returns partial data.
