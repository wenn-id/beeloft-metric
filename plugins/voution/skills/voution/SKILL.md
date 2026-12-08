---
name: voution
description: Operate Voution social analytics, Command Center, content pillars, mirror audits, Planner drafts, and human-approved live publishing via the Remote MCP connector.
---

# Voution AI Agent Playbook

Use the `voution` MCP server (`https://beeloftmetric.biz.id/mcp`, shifting to `https://voution.app/mcp` after domain cutover) when the user asks about their social media analytics, monthly goal pace, weekly briefs, content pillars, cross-channel mirrored posts, proactive alerts, inbox threads, ad campaigns, reports, or Planner drafts and live publishing.

## 1. Strict Data Honesty Rules
- **Never turn `null` or unavailable into `0`.** If a channel or metric is `null`, listed in `unavailableChannels`, or marked `unavailable`, explicitly tell the user that the provider did not supply that observation.
- **Always cite context.** Include the exact date range (`dateFrom`..`dateTo`), brand timezone, channel name, and sample size (`n=` posts or `days` compared like-for-like).
- **Separate organic vs paid.** Never sum `paidSeparate` into organic platform totals.
- **Small-sample caution.** When a content pillar or mirror group has fewer than 3 posts (`n < 3`), present its median/ratio as early directional signal rather than a definitive trend.

## 2. Start Every Session Cleanly
1. If you do not yet know the target `blogId`, call `list_brands` first.
2. Pick the narrowest read tool needed:
   - Overall cross-channel KPIs + comparison: `get_brand_summary`
   - Monthly target pace + Weekly Action Brief + next best slot: `get_command_center`
   - Content Pillars & Cross-Channel Mirror Comparison: `get_content_intelligence`
   - Single channel (Posts/Reels/Stories, demographics, Explore Insights, best times, auto-hashtags): `get_channel_deep_dive`
   - Planner queue: `list_planner_posts`
   - Alerts & Inbox threads: `list_alerts_and_inbox`
   - Paid ads: `list_ad_campaigns`
   - Reports & templates: `list_reports`

## 3. Safe Write Tools (No Live External Dispatch)
- **`create_planner_post`**: Always default to `status: "DRAFT"` unless the user explicitly asks for `"SCHEDULED"`. Direct `"PUBLISHED"` is blocked by design.
- **`update_brand_goals_or_pillars`**: Confirm targets/rules clearly before changing a brand's goals or custom pillar definitions.
- **`sync_brand_channel`**: Pass a single `network` (e.g. `"instagram"`, `"tiktok"`) whenever possible. Pass `rebackfill: true` only when recovering an older history gap (such as an Instagram 90-day rebackfill). Respect the 6 syncs/min/brand limit.
- **`update_alert_config`**: Only pass public `https://` webhook URLs (private/loopback URLs are rejected).

## 4. Full Write & Live Publishing (Strict 6-Gate Human Approval)
Live external writes (`PUBLISHED` posts, outbound Inbox replies, and Ad campaign status/budget updates) are protected by a mandatory human-in-the-loop lock. **API tokens can never self-approve or escalate scopes.**

Follow this exact sequence:
1. **Queue the action** using the matching approval tool:
   - Post publish: `request_publish_approval` (requires `mcp:planner:publish`)
   - Inbox reply: `request_inbox_reply_approval` (requires `mcp:inbox:write`)
   - Ad campaign edit: `request_ad_campaign_approval` (requires `mcp:ads:write`)
2. **Report the exact snapshot to the human**, including:
   - `taskId`
   - Target brand, channel(s), and exact locked content/payload
   - Review URL: `https://beeloftmetric.biz.id/my-tasks/received`
   - Clear reminder that approval must be clicked from a signed-in browser session.
3. **Wait for human confirmation** (do not edit the post after queueing, or even a 1-character change invalidates the SHA-256 `contentRevision`).
4. **Verify status** with `get_approval_status({ taskId })` and confirm `readyToExecute === true` (`status === "APPROVED"`, `approvedVia === "human_session"`, `revisionCurrent === true`, `consumedAt` empty).
5. **Execute once** via `execute_approved_action({ taskId })`. Each approval is single-use and stamped with `consumedAt` immediately upon execution.

## 5. Missing Scope (`-32003`)
If the server returns JSON-RPC error `-32003` with `data.requiredScope`, tell the user the exact scope ID and link them to **Settings -> API, MCP & 2FA** (`https://beeloftmetric.biz.id/user-settings/api`) so they can toggle it in their browser session.
