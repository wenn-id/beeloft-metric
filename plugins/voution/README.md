# Voution AI Agent Plugin & Connector

Universal connector bundle for connecting AI Agents to your live **Voution** workspace over **Remote MCP (Streamable HTTP JSON-RPC 2.0)** or **OpenAPI 3.1**.

- **Remote MCP Endpoint:** `https://voution.com/mcp`
- **OAuth 2.1 Discovery (RFC 9728):** `https://voution.com/.well-known/oauth-protected-resource`
- **OAuth 2.1 Auth Server (RFC 8414):** `https://voution.com/.well-known/oauth-authorization-server`
- **Dynamic Client Registration (RFC 7591):** `POST https://voution.com/oauth/register` (mandatory PKCE `S256`)
- **OpenAPI 3.1 Schema:** `https://voution.com/api/v2/openapi.json`
- **Public Docs:** `https://voution.com/docs`
- **Supported MCP Protocol Versions:** `2025-03-26`, `2024-11-05` (stateless edge-native)
- **Tools:** 18 tools (10 Read, 4 Safe Write, 3 Approval Queue, 1 6-Gate Executor)
- **Prompts:** 3 built-in prompts (`weekly-umkm-review`, `mirror-audit`, `draft-week-content`)

> Zero secrets are committed in this plugin bundle. Always supply your token via the `VOUTION_API_TOKEN` environment variable. Primary live endpoint is `https://voution.com` (legacy `beeloftmetric.biz.id` links 301-redirect for pages; API/MCP paths remain dual-hosted during transition).

## Prerequisites

1. Sign in to **Voution** in your browser and open **Settings -> API, MCP & 2FA** (`https://voution.com/user-settings/api`).
2. Copy your REST API Access Token (`bm_live_...`, legacy prefix retained for zero-downtime compatibility).
3. Toggle the exact **AI Agent MCP Scopes** you want to allow, then click **Save MCP scopes**.
   - High-impact scopes (`mcp:planner:publish`, `mcp:inbox:write`, `mcp:ads:write`) are **OFF by default** and always require signed-in human approval in **My Tasks** before execution.

## Quick Setup

### 1. Antigravity / Cursor
Set `VOUTION_API_TOKEN` in your environment, or install `plugins/voution/` as a local plugin. Direct MCP config (`mcp_config.json`):

```json
{
  "mcpServers": {
    "voution": {
      "serverUrl": "https://voution.com/mcp",
      "headers": {
        "Authorization": "Bearer ${VOUTION_API_TOKEN}"
      }
    }
  }
}
```

### 2. Claude Code / Claude Desktop
Use `.mcp.json`:

```json
{
  "mcpServers": {
    "voution": {
      "type": "http",
      "url": "https://voution.com/mcp",
      "headers": {
        "Authorization": "Bearer ${VOUTION_API_TOKEN}"
      }
    }
  }
}
```

### 3. ChatGPT Custom GPT Actions / n8n / LangChain
1. Import OpenAPI schema URL: `https://voution.com/api/v2/openapi.json`
2. Authentication: **API Key** -> **Bearer** (or custom header `X-Mc-Auth`) -> paste your token.

## Security Model (6-Gate Human-in-the-Loop Full Write)

Every live external write (`publish_post` -> `PUBLISHED`, `inbox_reply`, `ad_campaign_update`) is blocked on both `/mcp` and direct REST unless all 6 gates pass:
1. Explicit opt-in scope enabled by a human browser session (`PUT /api/v2/settings/users/mcp-scopes` rejects API tokens).
2. Brand write RBAC (`CLIENT_REVIEWER` collaborators cannot mutate).
3. Matching `ReviewTask` status is `APPROVED`.
4. Approved via real browser session cookie (`approvedVia: "human_session"`; `PATCH /api/v2/tasks/:id` with `APPROVED` rejects API tokens with `403 HUMAN_SESSION_REQUIRED`).
5. Exact cryptographic SHA-256 revision/payload hash match (`!stale`). Editing 1 character invalidates approval immediately.
6. Single-use execution (`consumedAt` unset; replay returns `APPROVAL_ALREADY_CONSUMED`).

## Quick Smoke Test (cURL)

```bash
curl -sS https://voution.com/mcp

curl -sS -X POST https://voution.com/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $VOUTION_API_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```
