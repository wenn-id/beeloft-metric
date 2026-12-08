<template>
  <div class="bm-public-page bm-docs-page">
    <a href="#docs-main" class="bm-skip-link">Skip to content</a>
    <BrandHeaderPublic />

    <main id="docs-main" class="bm-docs-container" tabindex="-1">
      <header class="bm-docs-hero">
        <span class="bm-docs-eyebrow">Remote MCP &amp; OpenAPI 3.1</span>
        <h1>Connect AI Agents to Voution safely.</h1>
        <p class="bm-docs-sub">
          Query verified multi-channel analytics, monthly goal pace, content pillars, and mirror comparisons directly from Claude, ChatGPT, Antigravity, Cursor, or n8n. Live publishing stays locked behind cryptographic human approval.
        </p>
        <div class="bm-docs-cta-row">
          <router-link :to="store.isAuthenticated ? '/user-settings/api' : '/register'" class="bm-public-button bm-public-button--primary">
            {{ store.isAuthenticated ? 'Get API token & scopes' : 'Start 14-day free trial' }}
          </router-link>
          <a :href="openApiUrl" target="_blank" rel="noopener noreferrer" class="bm-public-button">
            Open OpenAPI 3.1 JSON
          </a>
        </div>
      </header>

      <section class="bm-docs-section" aria-labelledby="endpoints-heading">
        <h2 id="endpoints-heading">Live Endpoints</h2>
        <div class="bm-docs-endpoint-grid">
          <article class="bm-docs-card">
            <div class="bm-docs-card__label">Remote MCP Server (Streamable HTTP JSON-RPC 2.0)</div>
            <div class="bm-docs-code-row">
              <code>{{ mcpUrl }}</code>
              <button type="button" class="bm-docs-copy" @click="copy(mcpUrl, 'mcp')">
                {{ copied === 'mcp' ? 'Copied' : 'Copy' }}
              </button>
            </div>
            <p class="bm-docs-note">Stateless Cloudflare Edge server supporting MCP protocol versions <code>2025-03-26</code> and <code>2024-11-05</code>, OAuth 2.1 + PKCE (<code>S256</code>) + Dynamic Client Registration, and static Bearer tokens. Rate limit: 60 tool calls/min per account.</p>
          </article>

          <article class="bm-docs-card">
            <div class="bm-docs-card__label">OAuth 2.1 Discovery (1-Click Claude &amp; ChatGPT MCP)</div>
            <div class="bm-docs-code-row">
              <code>{{ oauthResourceMetaUrl }}</code>
              <button type="button" class="bm-docs-copy" @click="copy(oauthResourceMetaUrl, 'oauth-meta')">
                {{ copied === 'oauth-meta' ? 'Copied' : 'Copy' }}
              </button>
            </div>
            <p class="bm-docs-note">
              RFC 9728 Protected Resource &amp; RFC 8414 Auth Server (<code>/.well-known/oauth-authorization-server</code>), RFC 7591 DCR (<code>POST /oauth/register</code>), mandatory PKCE <code>S256</code>, rotating 30-day refresh tokens, and RFC 7009 revocation.
            </p>
          </article>

          <article class="bm-docs-card">
            <div class="bm-docs-card__label">OpenAPI 3.1 Schema (ChatGPT Actions / n8n / LangChain)</div>
            <div class="bm-docs-code-row">
              <code>{{ openApiUrl }}</code>
              <button type="button" class="bm-docs-copy" @click="copy(openApiUrl, 'openapi')">
                {{ copied === 'openapi' ? 'Copied' : 'Copy' }}
              </button>
            </div>
            <p class="bm-docs-note">Authenticate with <code>Authorization: Bearer &lt;VOUTION_API_TOKEN&gt;</code> or <code>X-Mc-Auth</code> generated in Settings -&gt; API, MCP &amp; 2FA.</p>
          </article>
        </div>
      </section>

      <section class="bm-docs-section" aria-labelledby="setup-heading">
        <div class="bm-docs-head-row">
          <h2 id="setup-heading">Client Setup Snippets</h2>
          <div class="bm-docs-tabs" role="tablist" aria-label="AI client setup guides">
            <button
              v-for="tab in clientTabs"
              :key="tab.id"
              type="button"
              role="tab"
              class="bm-docs-tab"
              :class="{ 'bm-docs-tab--active': activeClient === tab.id }"
              :aria-selected="activeClient === tab.id"
              @click="activeClient = tab.id"
            >
              {{ tab.label }}
            </button>
          </div>
        </div>
        <div class="bm-docs-card">
          <pre class="bm-docs-pre"><code>{{ activeSnippet }}</code></pre>
          <div class="bm-docs-actions">
            <button type="button" class="bm-docs-copy" @click="copy(activeSnippet, 'snippet')">
              {{ copied === 'snippet' ? 'Copied snippet' : 'Copy config snippet' }}
            </button>
          </div>
        </div>
      </section>

      <section class="bm-docs-section" aria-labelledby="gates-heading">
        <h2 id="gates-heading">6-Gate Human-in-the-Loop Approval</h2>
        <p class="bm-docs-sub">
          Unlike plain chat confirmations, Voution enforces hard server-side gates on both <code>/mcp</code> and direct REST endpoints before any post goes <code>PUBLISHED</code>, any Inbox reply is sent, or any Meta Ad campaign is modified.
        </p>
        <ol class="bm-docs-gates">
          <li><strong>Opt-in high-privilege scope:</strong> <code>mcp:planner:publish</code>, <code>mcp:inbox:write</code>, and <code>mcp:ads:write</code> are OFF by default and cannot be self-enabled by an API token.</li>
          <li><strong>Brand write RBAC:</strong> Read-only <code>CLIENT_REVIEWER</code> collaborators cannot run write tools on shared brands.</li>
          <li><strong>Explicit ReviewTask approval:</strong> The agent queues an immutable preview in <strong>My Tasks</strong>; status must be <code>APPROVED</code>.</li>
          <li><strong>Verified human browser session:</strong> <code>PATCH /api/v2/tasks/:id</code> with <code>APPROVED</code> rejects API tokens with <code>403 HUMAN_SESSION_REQUIRED</code>. Zero self-approval.</li>
          <li><strong>SHA-256 content lock:</strong> Editing even 1 character of copy, media, schedule, or budget after approval invalidates the hash immediately (<code>APPROVAL_STALE_REVISION</code>).</li>
          <li><strong>Single-use execution:</strong> Each approved task is stamped with <code>consumedAt</code> upon dispatch so replays are blocked (<code>APPROVAL_ALREADY_CONSUMED</code>).</li>
        </ol>
      </section>

      <section class="bm-docs-section" aria-labelledby="tools-heading">
        <h2 id="tools-heading">18 Built-in MCP Tools &amp; 3 Prompts</h2>
        <div class="bm-docs-tool-grid">
          <article v-for="group in toolGroups" :key="group.title" class="bm-docs-card">
            <div class="bm-docs-card__label">{{ group.title }} ({{ group.items.length }})</div>
            <ul class="bm-docs-tool-list">
              <li v-for="item in group.items" :key="item.name">
                <code>{{ item.name }}</code>
                <span class="bm-docs-scope">{{ item.scope }}</span>
                <p>{{ item.desc }}</p>
              </li>
            </ul>
          </article>
        </div>
        <p class="bm-docs-note">
          Built-in MCP prompts: <code>weekly-umkm-review</code>, <code>mirror-audit</code>, and <code>draft-week-content</code>. Installable plugin bundle lives at <code>plugins/voution/</code> in the repository.
        </p>
      </section>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import BrandHeaderPublic from '@/components/common/BrandHeaderPublic.vue';
import { resolveLiveOrigin } from '@/config/brand';
import { useAppStore } from '@/stores/appStore';

const store = useAppStore();
const origin = computed(() => resolveLiveOrigin());
const mcpUrl = computed(() => `${origin.value}/mcp`);
const oauthResourceMetaUrl = computed(() => `${origin.value}/.well-known/oauth-protected-resource`);
const openApiUrl = computed(() => `${origin.value}/api/v2/openapi.json`);

const copied = ref('');
const activeClient = ref<'oauth2' | 'antigravity' | 'claude' | 'chatgpt' | 'curl'>('oauth2');

const clientTabs = [
  { id: 'oauth2' as const, label: '1-Click OAuth 2.1 (Claude / ChatGPT)' },
  { id: 'antigravity' as const, label: 'Antigravity / Cursor' },
  { id: 'claude' as const, label: 'Claude Code / Desktop' },
  { id: 'chatgpt' as const, label: 'ChatGPT Actions / n8n' },
  { id: 'curl' as const, label: 'cURL Smoke Test' }
];

const activeSnippet = computed(() => {
  if (activeClient.value === 'oauth2') {
    return `# 1-Click Remote MCP OAuth 2.1 Setup (Claude Connectors / ChatGPT Custom MCP / MCP Inspector)\n# Paste this single MCP URL - the client auto-discovers OAuth 2.1 + PKCE (S256) + Dynamic Client Registration:\n${mcpUrl.value}\n\n# Discovery & OAuth endpoints (auto-discovered via 401 WWW-Authenticate):\n# - Protected Resource (RFC 9728): ${origin.value}/.well-known/oauth-protected-resource\n# - Auth Server (RFC 8414):        ${origin.value}/.well-known/oauth-authorization-server\n# - Dynamic Registration (7591):   POST ${origin.value}/oauth/register\n# - Authorize (PKCE S256):         GET  ${origin.value}/oauth/authorize\n# - Token (rotating refresh):      POST ${origin.value}/oauth/token\n# - Revocation (RFC 7009):         POST ${origin.value}/oauth/revoke\n#\n# Note: On the browser consent screen you can pick exact MCP scopes AND restrict specific brands.\n# Every OAuth token keeps authMethod=api_token (6-gate human approval in My Tasks still applies).`;
  }
  if (activeClient.value === 'antigravity') {
    return JSON.stringify(
      {
        mcpServers: {
          voution: {
            serverUrl: mcpUrl.value,
            headers: {
              Authorization: 'Bearer ${VOUTION_API_TOKEN}'
            }
          }
        }
      },
      null,
      2
    );
  }
  if (activeClient.value === 'claude') {
    return JSON.stringify(
      {
        mcpServers: {
          voution: {
            type: 'http',
            url: mcpUrl.value,
            headers: {
              Authorization: 'Bearer ${VOUTION_API_TOKEN}'
            }
          }
        }
      },
      null,
      2
    );
  }
  if (activeClient.value === 'chatgpt') {
    return `# 1. Open ChatGPT Custom GPT -> Create new action -> Import from URL:\n${openApiUrl.value}\n\n# 2. Authentication:\n#    Type: API Key\n#    Auth Type: Bearer (or custom header X-Mc-Auth)\n#    Token: Paste your token from Settings -> API, MCP & 2FA\n\n# For n8n MCP Client node:\n#    Endpoint: ${mcpUrl.value}\n#    Header: Authorization: Bearer <VOUTION_API_TOKEN>`;
  }
  return `# Public MCP discovery (no token required)\ncurl -sS "${mcpUrl.value}"\n\n# List all 18 MCP tools\ncurl -sS -X POST "${mcpUrl.value}" \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer $VOUTION_API_TOKEN" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;
});

const toolGroups = [
  {
    title: 'Read Tools',
    items: [
      { name: 'list_brands', scope: 'mcp:brands:read', desc: 'List accessible brands, timezones, and connected channels.' },
      { name: 'get_brand_summary', scope: 'mcp:evolution:read', desc: 'Canonical cross-channel KPIs with like-for-like comparison.' },
      { name: 'get_command_center', scope: 'mcp:evolution:read', desc: 'Monthly goal pace, Weekly Action Brief, and next best slot.' },
      { name: 'get_content_intelligence', scope: 'mcp:evolution:read', desc: 'Content pillar lift vs median and cross-channel mirror audit.' },
      { name: 'get_channel_deep_dive', scope: 'mcp:evolution:read', desc: 'Posts, Reels, Stories, demographics, and Explore Insights.' },
      { name: 'list_planner_posts', scope: 'mcp:planner:read', desc: 'Filter DRAFT, SCHEDULED, PUBLISHED, and FAILED posts.' },
      { name: 'list_alerts_and_inbox', scope: 'mcp:inbox:read', desc: 'Read proactive alerts and unified Inbox threads.' },
      { name: 'list_ad_campaigns', scope: 'mcp:ads:read', desc: 'Read Meta, Google, and TikTok Ads spend and ROAS.' },
      { name: 'list_reports', scope: 'mcp:reports:read', desc: 'Inspect system/custom report templates and archive history.' },
      { name: 'get_approval_status', scope: 'mcp:brands:read', desc: 'Check ReviewTask status, SHA-256 lock, and consumedAt.' }
    ]
  },
  {
    title: 'Safe Write Tools',
    items: [
      { name: 'create_planner_post', scope: 'mcp:planner:write', desc: 'Create DRAFT (default) or SCHEDULED post respecting quota.' },
      { name: 'update_brand_goals_or_pillars', scope: 'mcp:goals:write', desc: 'Update monthly goals, pillar rules, or post overrides.' },
      { name: 'sync_brand_channel', scope: 'mcp:sync:write', desc: 'Trigger rate-limited channel sync (supports rebackfill: true).' },
      { name: 'update_alert_config', scope: 'mcp:alerts:write', desc: 'Configure thresholds and SSRF-validated HTTPS webhook.' }
    ]
  },
  {
    title: 'Approval-Gated Full Write',
    items: [
      { name: 'request_publish_approval', scope: 'mcp:planner:publish', desc: 'Lock post revision (SHA-256) and create a ReviewTask.' },
      { name: 'request_inbox_reply_approval', scope: 'mcp:inbox:write', desc: 'Lock exact reply text hash for human approval in My Tasks.' },
      { name: 'request_ad_campaign_approval', scope: 'mcp:ads:write', desc: 'Lock Meta Ad status or daily budget update payload hash.' },
      { name: 'execute_approved_action', scope: 'dynamic', desc: 'Verify all 6 gates and execute live publish/reply/ad update once.' }
    ]
  }
];

async function copy(text: string, key: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    copied.value = key;
    window.setTimeout(() => {
      if (copied.value === key) copied.value = '';
    }, 1800);
  } catch {
    copied.value = '';
  }
}
</script>

<style scoped>
.bm-docs-container {
  width: 100%;
  max-width: 1120px;
  margin-inline: auto;
  padding: clamp(56px, 8vw, 96px) clamp(18px, 3vw, 36px) 84px;
  display: flex;
  flex-direction: column;
  gap: 3rem;
}

.bm-docs-hero {
  max-width: 720px;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-docs-eyebrow {
  display: inline-flex;
  align-self: flex-start;
  padding: 0.3rem 0.7rem;
  border-radius: 999px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--bm-text-muted);
}

.bm-docs-hero h1 {
  font-family: var(--font-display);
  font-size: clamp(2.2rem, 5vw, 3.75rem);
  font-weight: 400;
  line-height: 1.06;
  letter-spacing: -0.04em;
  margin: 0;
}

.bm-docs-sub {
  color: var(--bm-text-muted);
  font-size: 1rem;
  line-height: 1.6;
  margin: 0;
}

.bm-docs-cta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  padding-top: 0.5rem;
}

.bm-docs-section {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-docs-section h2 {
  font-family: var(--font-display);
  font-size: clamp(1.5rem, 2.8vw, 2.1rem);
  font-weight: 400;
  letter-spacing: -0.03em;
  margin: 0;
}

.bm-docs-endpoint-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
  gap: 1rem;
}

.bm-docs-tool-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  gap: 1rem;
}

.bm-docs-card {
  padding: 1.25rem;
  border-radius: var(--bm-radius-lg, 14px);
  border: 1px solid var(--bm-divider);
  background: var(--bm-elevated, var(--bm-surface));
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.bm-docs-card__label {
  font-size: 0.8rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--bm-text-muted);
}

.bm-docs-code-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding: 0.65rem 0.85rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  overflow-wrap: anywhere;
  font-size: 0.86rem;
}

.bm-docs-copy {
  min-height: 36px;
  padding: 0 0.85rem;
  border-radius: 999px;
  border: 1px solid var(--bm-control-border);
  background: var(--bm-surface);
  color: var(--bm-text);
  font-size: 0.8rem;
  font-weight: 600;
  cursor: pointer;
}

.bm-docs-head-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
}

.bm-docs-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.bm-docs-tab {
  min-height: 38px;
  padding: 0 0.9rem;
  border-radius: 999px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-surface);
  color: var(--bm-text-muted);
  font-size: 0.82rem;
  font-weight: 600;
  cursor: pointer;
}

.bm-docs-tab--active {
  background: var(--bm-text);
  color: var(--bm-bg);
  border-color: var(--bm-text);
}

.bm-docs-pre {
  margin: 0;
  padding: 1rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  font-size: 0.82rem;
  line-height: 1.55;
  overflow-x: auto;
}

.bm-docs-actions {
  display: flex;
  justify-content: flex-end;
}

.bm-docs-note {
  margin: 0;
  font-size: 0.85rem;
  color: var(--bm-text-muted);
  line-height: 1.5;
}

.bm-docs-gates {
  margin: 0;
  padding-left: 1.35rem;
  display: grid;
  gap: 0.65rem;
  line-height: 1.55;
  font-size: 0.94rem;
}

.bm-docs-tool-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.bm-docs-tool-list li {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding-bottom: 0.65rem;
  border-bottom: 1px solid var(--bm-divider);
}

.bm-docs-tool-list li:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.bm-docs-tool-list p {
  margin: 0;
  font-size: 0.82rem;
  color: var(--bm-text-muted);
}

.bm-docs-scope {
  font-size: 0.72rem;
  color: var(--bm-text-muted);
  font-family: var(--font-mono, monospace);
}
</style>
