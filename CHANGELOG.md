# Changelog

All notable changes shipped to **Voutio** (formerly BeeloftMetric) are documented here.
A public web view is also served at `https://beeloftmetric.biz.id/changelog`.

## 2026-12-08 - Phase 2: 11-Platform Publishing Parity, R2 Multipart & Pro Planner
- **GitHub rebrand:** Renamed repository from `wenn-id/beeloft-metric` to `wenn-id/voutio`; added `LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, and `.github/` templates.
- **Publishing expanded from 6 to 11 live destinations:**
  - Added **TikTok** Content Posting API v2 (direct video post, Creator Inbox draft export, and multi-photo carousel up to 35 images).
  - Added **YouTube / Shorts** Data API v3 resumable video upload with `#Shorts` helper and privacy controls.
  - Added **Pinterest** API v5 pin creation (single image and multi-image pin carousel with board ID, title, and destination link).
  - Added **Telegram** Bot API connection verifier & publisher (`sendMessage`, `sendPhoto`, `sendVideo`, `sendDocument`, `sendMediaGroup`).
  - Added **Discord** Webhook connection verifier (strict Discord host allowlist) & publisher with optional rich embed support.
  - Upgraded **Instagram** with Reels video (`REELS`), **Stories** (`STORIES`), collaborator handles (up to 3), and optional first comment.
  - Upgraded **Facebook Page** with single/multi-photo, video, and optional first comment publishing.
  - Upgraded **Threads** with image/video media and **multi-part threads (up to 11 chained posts)** with configurable delay.
  - Upgraded **LinkedIn** with **PDF document carousel** upload flow (`Documents API` -> `rest/posts`).
- **Cloudflare R2 Multipart Media & Range Streaming:**
  - Added chunked multipart upload endpoints (`GET /api/v2/media/capabilities`, `POST /api/v2/media/multipart/init`, `PUT /api/v2/media/multipart/:uploadId/part/:partNumber`, `POST /api/v2/media/multipart/:uploadId/complete`, `DELETE /api/v2/media/multipart/:uploadId`) gated safely on `env.MEDIA_BUCKET` with HMAC-SHA256 `uploadToken` integrity and Part 1 magic-byte verification (supports videos up to 1 GB, `.mov`, and `.pdf` documents).
  - Added HTTP `Range` (`206 Partial Content`) serving on `GET /api/v2/media/:id`.
- **Pro Planner Workflow:**
  - Added per-network overrides (`networkOverrides`) folded into SHA-256 `contentRevision` approval hashing.
  - Added side-by-side multi-platform live preview inside the Planner composer.
  - Added `Idempotency-Key` header deduplication on `POST /api/v2/planner/posts`.
  - Added RFC 4180 **CSV Bulk Import** (`POST /api/v2/planner/bulk-import`) with `dryRun` preview & validation (up to 100 rows).
  - Added **Idea Board** (`BACKLOG`, `WRITING`, `READY`, `SCHEDULED`) with 1-click promote to Planner draft.

## 2026-12-08 - Phase 1: Voutio Rebrand, Pricing, Public Docs & Plugin (`23732da`)
- Rebranded user-facing UI, metadata, SEO canonicals, transactional emails, PDF/CSV exports, OpenAPI 3.1, and Remote MCP (`server.name: "voutio"`) from **BeeloftMetric** to **Voutio** with zero downtime on `beeloftmetric.biz.id`.
- Updated pricing tiers with USD/IDR dual currency toggle: Free (\$0 / Rp0, 14-day Growth trial), Creator (\$5 / Rp49k), Growth (\$19 / Rp199k), Agency (\$59 / Rp649k).
- Added public `/docs` (`DocsView.vue`) and `/changelog` (`ChangelogView.vue`) routes and updated `sitemap.xml`.
- Replaced `plugins/beeloft-metric/` with `plugins/voutio/`.
- Added `docs/VOUTIO_DOMAIN_CUTOVER.md` for future `voutio.app` cutover and billing secrets setup.

## 2026-12-08 - Earlier Production Hardening
- **`e1bdb80`:** Fixed Resend `422` sender validation via `parseSenderAddress()` guard and updated live `EMAIL_FROM` secret.
- **`8c8343a`:** Added Instagram 90-day `rebackfill=1`, isolated ephemeral Stories from `POST_INVENTORY_TABLE_CAP`, preserved legacy D1 insights, and added Stories archive banner.
- **`94fcffe`:** Fixed stale-request loading spinner hotfix in `InboxView`, `PlannerView`, `ReportingView`, and `TasksView`.
- **`281895a`:** Shipped Remote MCP Server (`/mcp`, 18 tools, 3 prompts), OpenAPI 3.1 (`/api/v2/openapi.json`), 6-gate SHA-256 human-in-the-loop approval, editable MCP scopes, and 50-row agent audit log.
