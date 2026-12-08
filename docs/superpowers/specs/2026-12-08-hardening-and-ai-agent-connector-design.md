# Project Hardening & Universal AI Agent Connector Design Spec

**Date:** 2026-12-08
**Goal:**
1. **Tahap 1 (Hardening & Maturity):** Fix real stale-response races and silent uncaught async failures found in `PlannerView.vue`, `InboxView.vue`, and `ReportingView.vue`; upgrade API token regeneration and notification read mutations to atomic `runAtomicUserMutation` with rate limiting; add toggleable, allowlist-validated MCP scopes.
2. **Tahap 2 (AI Agent Connector & Plugin):** Expose a production **Remote MCP Server** (`https://beeloftmetric.biz.id/mcp`, Streamable HTTP JSON-RPC 2.0), a live **OpenAPI 3.1 schema** (`GET /api/v2/openapi.json`) for ChatGPT Custom GPT Actions & automation platforms, an **agent call audit log**, a **1-click Connect AI Agent UI** in Settings -> API, MCP & 2FA, and an installable **Plugin Bundle** (`plugins/beeloft-metric/`) compatible with Antigravity, Claude, and Cursor.

---

## Tahap 1: Project Hardening & Bug Fixes

### 1.1 Frontend Stale-Response & Error-Handling Fixes
(Note: `AdvertisingView.vue` already uses `createLatestRequestGuard()` and wraps every mutation in `try/catch` with `errorMsg`.)

- **`src/views/app/InboxView.vue`**:
  - Add `createLatestRequestGuard()` to `loadThreads()` so rapid brand/status/network switches cannot overwrite current view with stale thread lists.
  - Add inline dismissible error banner (`role="alert"`) and wrap `loadThreads`, `sendReply`, and `toggleResolved` in `try/catch`.
- **`src/views/app/ReportingView.vue`**:
  - Add `createLatestRequestGuard()` to `loadReports()` so rapid brand switches cannot mix report histories or Studio decks.
  - Add inline dismissible error banner (`role="alert"`) and wrap `loadReports`, `submitGenerate`, `submitCustomTemplate`, `saveStudioBlocks`, `submitCampaignTracker`, `toggleArchiveCamp`, and `downloadReport` in `try/catch`.
- **`src/views/app/PlannerView.vue`**:
  - Add `createLatestRequestGuard()` to `loadPlanner()` so rapid brand switches drop stale planner loads.
  - Add page-level dismissible error banner (`role="alert"`) and wrap all 12 currently uncaught mutations (`markPublished`, `runDueQueueNow`, `deletePost`, `restorePost`, `createLibraryTemplate`, `deleteLibraryItem`, `createAutoList`, `toggleAutoList`, `addAutoListEntry`, `removeAutoListEntry`, `submitFlow`, `toggleFlowStatus`) in `try/catch` (keeping form modals open when submit fails so user input is never lost).

### 1.2 Backend API Token, Scope & Notification Hardening
- **`POST /api/v2/settings/users/tokens/regenerate`** (`server/routes/productionExtras.ts`):
  - Add `enforceRateLimit` (max 5 rotations per 10 minutes per user).
  - Persist rotated token via `runAtomicUserMutation` instead of non-atomic `repo.saveUser(user)`.
- **`PUT /api/v2/settings/users/mcp-scopes`** (`server/routes/productionExtras.ts`):
  - Allow authenticated user to toggle exact AI Agent scopes against a strict server allowlist (`ALL_MCP_SCOPES`), persisted atomically via `runAtomicUserMutation`.
- **`GET /api/v2/settings/users/mcp-audit`** (`server/routes/productionExtras.ts`):
  - Return the latest 50 recorded MCP/AI Agent tool invocations (`mcpAuditLog` stored inside workspace JSON, zero D1 migration needed) with timestamp, tool name, scope checked, `blogId`, status (`ok` | `denied` | `error`), and short detail.
- **`POST /api/v2/notifications/:id/read`** (`server/routes/productionCore.ts`):
  - Upgrade direct `repo.saveUser(user)` to `runAtomicUserMutation` so marking alerts read never collides with background cron auto-sync or alert emission.

---

## Tahap 2: Universal AI Agent Connector & Plugin Bundle

### 2.1 Scopes & Security Model (`server/services/mcpScopes.ts`)

Every MCP tool checks:
1. Valid authentication via `Authorization: Bearer <apiToken>` or `X-Mc-Auth: <apiToken>` (or active session cookie).
2. Rate limit via `enforceRateLimit` (`mcp_rpc:u:<userId>`, max 60 tool calls/min per user; `sync_brand_channel` also enforces the existing per-brand sync rate limit).
3. Explicit scope membership in `user.workspace.user.approvedMcpScopes`. Missing scope returns JSON-RPC error `-32003` with `data.requiredScope` and human instructions to enable it in Settings -> API, MCP & 2FA.
4. Tenant/brand isolation via existing `resolveBrandAccess(repo, user, blogId, { requireWrite })` so collaborators only access their assigned brands and read-only reviewers can never invoke write tools even if their user account has a write scope enabled.
5. **Strict Human-in-the-Loop Approval Gate for Full Write (Zero Self-Approval)**:
   - `authGuard.ts` exposes `resolveAuthContext(req, repo)` tracking `authMethod: 'session' | 'api_token'`.
   - **Self-approval impossible**: `PATCH /api/v2/tasks/:id` with `status: 'APPROVED'` rejects `api_token` requests with HTTP `403 HUMAN_SESSION_REQUIRED`. Only a human logged in via browser session cookie (stamping `approvedVia: 'human_session'`) can approve tasks.
   - **Direct REST bypass closed**: `PATCH /api/v2/planner/posts/:id` with `{ status: 'PUBLISHED' }` when authenticated via `api_token` (rather than browser session) rejects with HTTP `403 APPROVAL_REQUIRED` unless a matching, unconsumed, human-approved `ReviewTask` with exact SHA-256 `contentRevision` exists (and marks it `consumedAt` upon dispatch).
   - **6-Gate Execution Check** for every live external write (`publish_post` -> `PUBLISHED`, `inbox_reply`, `ad_campaign_update`):
     1. Token holds the exact high-privilege scope (`mcp:planner:publish`, `mcp:inbox:write`, or `mcp:ads:write`).
     2. User holds `requireWrite: true` RBAC on the target `blogId`.
     3. Matching `ReviewTask` exists and `status === 'APPROVED'`.
     4. `task.approvedVia === 'human_session'` (never approved via API token or MCP).
     5. `task.stale !== true` and cryptographic SHA-256 hash matches exact current content (`contentRevision` for posts via `computePlannerContentRevision`, `actionPayloadHash` for Inbox replies and Ad campaign updates). Changing even 1 character or 1 rupiah after approval invalidates the approval immediately (`APPROVAL_STALE_REVISION`).
     6. `task.consumedAt` is unset (single-use approval, preventing replay/double-publish).
   - **Still permanently forbidden via AI Agent**: deleting brands/users, rotating API tokens, changing passwords/email/2FA, modifying `approvedMcpScopes`, or approving review tasks.

Supported scopes (`ALL_MCP_SCOPES`):
- **Read scopes**:
  - `mcp:brands:read` (default ON; legacy fallback grants when `mcp:evolution:read` is present)
  - `mcp:evolution:read` (default ON)
  - `mcp:planner:read` (default ON when `mcp:planner:write` or explicitly enabled)
  - `mcp:reports:read` (default ON)
  - `mcp:inbox:read`
  - `mcp:ads:read`
- **Safe write scopes** (toggleable in Settings, no external publish):
  - `mcp:planner:write` (create/update `DRAFT` or `SCHEDULED` post; respects monthly quota)
  - `mcp:goals:write` (update monthly goals, content pillars, and post pillar overrides)
  - `mcp:sync:write` (trigger rate-limited single-channel live sync)
  - `mcp:alerts:write` (update proactive alert config; SSRF-validated webhook URL)
- **Approval-gated Full Write scopes** (default **OFF**; opt-in in Settings, EVERY execution requires `human_session` approval in `TasksView.vue`):
  - `mcp:planner:publish` (submit post for publish approval + execute live `PUBLISHED` dispatch after human approval)
  - `mcp:inbox:write` (submit Inbox DM/comment reply for approval + send reply after human approval)
  - `mcp:ads:write` (submit Meta Ad campaign status/budget update for approval + execute after human approval)

### 2.2 Remote MCP Server (`POST /mcp`, `GET /mcp`, `DELETE /mcp`)

Implemented in `server/services/mcpServer.ts` and mounted on both Fastify (`server/routes/productionCore.ts`) and Cloudflare Worker (`worker/index.ts` `isBackendPath` + CORS headers in `edgeRouter.ts`).

Protocol: **MCP Streamable HTTP (JSON-RPC 2.0)** supporting protocol versions `2025-03-26` and `2024-11-05` (stateless edge-compatible, ideal for Cloudflare Workers without Durable Objects):
- `POST /mcp`: handles `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, `prompts/list`, `prompts/get`.
- `GET /mcp`: returns `405 Method Not Allowed` with `Allow: POST, DELETE, OPTIONS` when `Accept: text/event-stream` per MCP Streamable HTTP stateless spec, and JSON discovery metadata otherwise.
- `DELETE /mcp`: returns `200 { ok: true }` for clean stateless session teardown.

**18 MCP Tools (reusing existing canonical services verbatim, zero duplicate metric formulas):**

| Tool Name | Required Scope | Access | Underlying Service |
|---|---|---|---|
| `list_brands` | `mcp:brands:read` | Read | `listAccessibleBrands` |
| `get_brand_summary` | `mcp:evolution:read` | Read | `computeCanonicalBrandMetrics`, `comparePeriodsLikeForLike`, `buildBrandCommandCenter`, `buildBrandContentIntelligence` |
| `get_command_center` | `mcp:evolution:read` | Read | `buildBrandCommandCenter` (MTD goals, pace, deterministic Weekly Action Brief, `nextBestSlot`) |
| `get_content_intelligence` | `mcp:evolution:read` | Read | `buildBrandContentIntelligence` (content pillars + cross-channel mirror IG/FB/TikTok comparison) |
| `get_channel_deep_dive` | `mcp:evolution:read` | Read | `buildEvolutionDeepDive` (Posts/Reels/Stories, demographics, Explore Insights, best times, auto-hashtags, Compare Period) |
| `list_planner_posts` | `mcp:planner:read` | Read | Brand-scoped planner posts filtered by optional `status` and `limit` |
| `list_alerts_and_inbox` | `mcp:inbox:read` | Read | Brand-scoped unread/recent proactive notifications + Inbox threads summary |
| `list_ad_campaigns` | `mcp:ads:read` | Read | Brand-scoped `adCampaigns` window metrics + spend/ROAS |
| `list_reports` | `mcp:reports:read` | Read | System/custom report templates & archived report history |
| `get_approval_status` | `mcp:brands:read` | Read | Inspect pending/approved/rejected `ReviewTask` status, revision lock, reviewer note, and `consumedAt` |
| `create_planner_post` | `mcp:planner:write` | Safe Write | Creates `DRAFT` (default) or `SCHEDULED` post atomically with quota check (`checkMonthlyPostQuota`); blocks unapproved `PUBLISHED` |
| `update_brand_goals_or_pillars` | `mcp:goals:write` | Safe Write | Updates monthly goals, custom content pillars, or post pillar override atomically |
| `sync_brand_channel` | `mcp:sync:write` | Safe Write | Triggers single-channel live sync (`syncBrandChannelMetrics` + `mergeSyncedBrandState` + `evaluateBrandAlerts`) under strict per-brand rate limit |
| `update_alert_config` | `mcp:alerts:write` | Safe Write | Updates `BrandAlertConfig` (SSRF-safe HTTPS webhook) atomically |
| `request_publish_approval` | `mcp:planner:publish` | Approval Queue | Creates or locks a `DRAFT` post with SHA-256 `contentRevision`, creates a `PENDING` `ReviewTask` (`requestedByAgent: true`, `actionKind: 'publish_post'`), notifies reviewer in-app + optional email/webhook |
| `request_inbox_reply_approval` | `mcp:inbox:write` | Approval Queue | Snapshots `{ threadId, replyText }` + SHA-256 `actionPayloadHash`, creates `PENDING` `ReviewTask` (`actionKind: 'inbox_reply'`), notifies reviewer |
| `request_ad_campaign_approval` | `mcp:ads:write` | Approval Queue | Snapshots `{ campaignId, nextStatus, nextDailyBudget }` + SHA-256 `actionPayloadHash`, creates `PENDING` `ReviewTask` (`actionKind: 'ad_campaign_update'`), notifies reviewer |
| `execute_approved_action` | Matching action scope (`mcp:planner:publish` / `mcp:inbox:write` / `mcp:ads:write`) | **Full Write (6-Gate)** | Atomically verifies all 6 gates (`scope`, `RBAC`, `APPROVED`, `human_session`, SHA-256 hash match, `!consumedAt`), dispatches live publish (`PUBLISHED`) / Inbox reply / Meta Ad campaign update, stamps `consumedAt` + `mcpAuditLog` |

### 2.2.1 Unified Approval Queue UI (`src/views/app/TasksView.vue`)
- Extend existing `ReviewTask` cards in `TasksView.vue` to clearly display:
  - **`AI Agent`** badge when `task.requestedByAgent === true`
  - Action label (`Publish Live Post`, `Send Inbox Reply`, or `Update Ad Campaign`)
  - Exact immutable preview payload (caption/channels/media for posts, thread + exact reply text for Inbox, campaign + exact status/budget for Ads)
  - **`Executed`** badge with timestamp once `task.consumedAt` is set (or `Ready for Agent / Approved` after human approval).

**3 Built-in MCP Prompts** (discoverable by Claude/Cursor/Antigravity):
- `weekly-umkm-review`: pull brand summary + command center + alerts and produce an actionable Indonesian/English weekly owner brief.
- `mirror-audit`: compare mirrored posts across IG, FB, and TikTok and explain which content pillar outperforms median.
- `draft-week-content`: use best posting slot + winning post angle to propose and optionally save 3 `DRAFT` posts in Planner.

### 2.3 OpenAPI 3.1 Schema (`GET /api/v2/openapi.json`)

Implemented in `server/services/openApiSpec.ts` (public read-only endpoint returning valid OpenAPI 3.1.0 JSON pointing to `https://beeloftmetric.biz.id`, documenting Bearer & `X-Mc-Auth` security schemes and every key Analytics, Command Center, Pillars/Mirrors, Planner, Alerts, Reports, Inbox, and Ads endpoint). Ready to paste directly into **ChatGPT Custom GPT Actions**, **n8n HTTP Request / AI Tool**, **LangChain**, and **OpenClaw**.

### 2.4 Settings -> API, MCP & 2FA UI (`src/views/app/UserSettingsView.vue`)

Upgrade Tab 3 (**API, MCP & 2FA**) with:
- Interactive **MCP Scope Toggles** (grouped clearly into *Read* and *Safe Write*, showing descriptions and saving via `PUT /api/v2/settings/users/mcp-scopes`).
- **Connect AI Agent** card with endpoint URLs (`https://beeloftmetric.biz.id/mcp` and `https://beeloftmetric.biz.id/api/v2/openapi.json`) + tabbed **1-click Copy Config** snippets for **Antigravity / Cursor**, **Claude Desktop / Claude Code**, and **ChatGPT Actions / cURL** (with safe token mask toggle so screenshots never accidentally leak the user's live token!).
- **Recent AI Agent Activity** table reading `GET /api/v2/settings/users/mcp-audit` (shows timestamp, tool called, status badge, brand ID, and note).

### 2.5 Installable Plugin Bundle (`plugins/beeloft-metric/`)

Created inside the repository at `plugins/beeloft-metric/` so it can be shared, versioned, and installed into Antigravity, Claude Code, or Cursor as a single unit:
```text
plugins/beeloft-metric/
├── plugin.json                      # Antigravity plugin manifest (name, displayName, version, description, logo, suggestedPrompts)
├── mcp_config.json                  # Remote Streamable HTTP MCP config using ${BEELOFT_API_TOKEN}
├── .mcp.json                        # Claude Code / Cursor compatible remote MCP config
├── assets/logo.svg                  # BeeloftMetric brand logo (copied from public/favicon.svg)
├── skills/beeloft-metric/SKILL.md   # Agent playbook for using BeeloftMetric tools safely (honest null-vs-zero, sample size, DRAFT-first)
└── README.md                        # Step-by-step setup guide for Antigravity, Claude, Cursor, ChatGPT Actions, and n8n
```
*(Note: Uses `${BEELOFT_API_TOKEN}` placeholder so zero live secrets are ever committed to Git.)*

---

## Verification Plan

1. **`server/__tests__/hardening-and-mcp.test.ts`**:
   - Atomic token rotation + rate limit (`429` on 6th rotation).
   - Scope editor `PUT /api/v2/settings/users/mcp-scopes` validates allowlist (`400` on unknown scope) and persists atomically.
   - `POST /mcp` JSON-RPC lifecycle: `initialize`, `tools/list` (all 18 tools + annotations), `prompts/list`, `prompts/get`.
   - Scope enforcement: revoking `mcp:planner:write`, `mcp:goals:write`, or `mcp:planner:publish` rejects tool call with `-32003` + logs `denied` entry in `mcp-audit`.
   - Strict Human-in-the-Loop Approval Gate:
     - API token calling `PATCH /api/v2/tasks/:id` with `status: 'APPROVED'` is rejected with `403 HUMAN_SESSION_REQUIRED` (zero self-approval!).
     - API token calling `PATCH /api/v2/planner/posts/:id` with `status: 'PUBLISHED'` without a matching approved task is rejected with `403 APPROVAL_REQUIRED`.
     - `request_publish_approval` creates `PENDING` task with `requestedByAgent: true`, `actionKind: 'publish_post'`, immutable preview, and SHA-256 `contentRevision`.
     - Editing the post by 1 character after human browser approval causes `execute_approved_action` to fail closed with `APPROVAL_STALE_REVISION`.
     - Human browser session approval (`approvedVia: 'human_session'`) allows `execute_approved_action` to publish live (`PUBLISHED`) / send Inbox reply / update Meta Ad campaign exactly ONCE; replaying the same `taskId` is blocked (`APPROVAL_ALREADY_CONSUMED`).
   - Tool execution: `list_brands`, `get_command_center`, `get_content_intelligence`, `create_planner_post`, `update_brand_goals_or_pillars`, `update_alert_config` (blocks SSRF `http://127.0.0.1`).
   - Collaborator RBAC isolation: `CLIENT_REVIEWER` cannot execute write tools on owner's brand even with `mcp:planner:write` in their scopes.
   - `GET /api/v2/openapi.json` returns valid OpenAPI `3.1.0` JSON with `beeloftmetric.biz.id` server and documented paths.
   - Static check verifying `InboxView.vue`, `ReportingView.vue`, and `PlannerView.vue` use `createLatestRequestGuard()` and catch async errors.
2. Validate `plugins/beeloft-metric/plugin.json`, `mcp_config.json`, and `.mcp.json` parse cleanly as valid JSON.
3. Full `vitest run` across all test files + `vue-tsc --noEmit` + `vite build` + `wrangler deploy --dry-run`.
4. Commit, push, deploy to Cloudflare Workers (after confirmation), and verify live `POST https://beeloftmetric.biz.id/mcp` (`401` without token, `200` `initialize` contract) and `GET https://beeloftmetric.biz.id/api/v2/openapi.json` (`200`).
