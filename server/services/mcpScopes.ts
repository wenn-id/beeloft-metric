import { sha256Hex } from '../security/crypto.js';
import type { BeeloftDatabase, McpAuditEntry, ReviewTask } from '../types.js';

export type McpScopeId =
  | 'mcp:brands:read'
  | 'mcp:evolution:read'
  | 'mcp:planner:read'
  | 'mcp:reports:read'
  | 'mcp:inbox:read'
  | 'mcp:ads:read'
  | 'mcp:planner:write'
  | 'mcp:goals:write'
  | 'mcp:sync:write'
  | 'mcp:alerts:write'
  | 'mcp:planner:publish'
  | 'mcp:inbox:write'
  | 'mcp:ads:write';

export interface McpScopeDefinition {
  id: McpScopeId;
  label: string;
  group: 'read' | 'safe_write' | 'approval_write';
  description: string;
  defaultEnabled: boolean;
}

export const MCP_SCOPE_CATALOG: McpScopeDefinition[] = [
  {
    id: 'mcp:brands:read',
    label: 'Brands & Approval Status (Read)',
    group: 'read',
    description: 'List accessible brands, connected social channels, and inspect ReviewTask approval status.',
    defaultEnabled: true
  },
  {
    id: 'mcp:evolution:read',
    label: 'Analytics, Command Center & Insights (Read)',
    group: 'read',
    description: 'Read Brand Summary, monthly goal pace, Weekly Action Brief, content pillars, mirror comparisons, and channel deep-dives.',
    defaultEnabled: true
  },
  {
    id: 'mcp:planner:read',
    label: 'Planner Queue & Drafts (Read)',
    group: 'read',
    description: 'List scheduled, draft, published, and failed posts across accessible brands.',
    defaultEnabled: true
  },
  {
    id: 'mcp:reports:read',
    label: 'Reports & Templates (Read)',
    group: 'read',
    description: 'List report templates and archived report history.',
    defaultEnabled: true
  },
  {
    id: 'mcp:inbox:read',
    label: 'Alerts & Unified Inbox (Read)',
    group: 'read',
    description: 'Read proactive viral/drop/health alerts and Inbox conversations.',
    defaultEnabled: false
  },
  {
    id: 'mcp:ads:read',
    label: 'Advertising Campaigns (Read)',
    group: 'read',
    description: 'Read Meta Ads, Google Ads, and TikTok Ads campaign performance and ROAS.',
    defaultEnabled: false
  },
  {
    id: 'mcp:planner:write',
    label: 'Create Draft & Scheduled Posts (Safe Write)',
    group: 'safe_write',
    description: 'Create DRAFT or SCHEDULED posts in Planner respecting monthly quota. Cannot directly publish.',
    defaultEnabled: true
  },
  {
    id: 'mcp:goals:write',
    label: 'Goals & Content Pillars (Safe Write)',
    group: 'safe_write',
    description: 'Update monthly goals, custom content pillar rules, and per-post pillar overrides.',
    defaultEnabled: false
  },
  {
    id: 'mcp:sync:write',
    label: 'Live Channel Sync (Safe Write)',
    group: 'safe_write',
    description: 'Trigger rate-limited single-channel live metrics sync.',
    defaultEnabled: false
  },
  {
    id: 'mcp:alerts:write',
    label: 'Proactive Alert Settings (Safe Write)',
    group: 'safe_write',
    description: 'Update alert thresholds and SSRF-validated public HTTPS webhook URL.',
    defaultEnabled: false
  },
  {
    id: 'mcp:planner:publish',
    label: 'Publish Live Posts (Approval Required)',
    group: 'approval_write',
    description: 'Submit posts for human review and execute live PUBLISHED dispatch ONLY after a signed-in human approves the exact SHA-256 revision in Tasks.',
    defaultEnabled: false
  },
  {
    id: 'mcp:inbox:write',
    label: 'Send Inbox Replies (Approval Required)',
    group: 'approval_write',
    description: 'Queue DM/comment replies for human review and dispatch ONLY after human approval of the exact reply text hash.',
    defaultEnabled: false
  },
  {
    id: 'mcp:ads:write',
    label: 'Modify Meta Ad Campaigns (Approval Required)',
    group: 'approval_write',
    description: 'Queue Meta Ad pause/resume or daily budget edits for human review and execute ONLY after human approval of the exact payload hash.',
    defaultEnabled: false
  }
];

const VALID_SCOPE_SET = new Set<string>(MCP_SCOPE_CATALOG.map((s) => s.id));
const MAX_MCP_AUDIT_LOG = 50;

export function hasMcpScope(approvedScopes: string[] | undefined, required: McpScopeId): boolean {
  const list = Array.isArray(approvedScopes) ? approvedScopes : [];
  if (list.includes(required)) return true;
  // Backward compatibility for accounts provisioned before explicit brands:read and planner:read existed.
  if (required === 'mcp:brands:read' && list.includes('mcp:evolution:read')) return true;
  if (required === 'mcp:planner:read' && list.includes('mcp:planner:write')) return true;
  return false;
}

export function validateMcpScopesInput(
  raw: unknown
): { ok: true; scopes: McpScopeId[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'scopes must be an array of scope IDs.' };
  }
  const deduped: McpScopeId[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const id = String(item ?? '').trim();
    if (!VALID_SCOPE_SET.has(id)) {
      return { ok: false, error: `Unknown or disallowed MCP scope: "${id}".` };
    }
    if (!seen.has(id)) {
      seen.add(id);
      deduped.push(id as McpScopeId);
    }
  }
  return { ok: true, scopes: deduped };
}

export async function computeActionPayloadHash(
  actionKind: NonNullable<ReviewTask['actionKind']>,
  payload: Record<string, unknown>
): Promise<string> {
  const canonicalKeys = Object.keys(payload).sort();
  const normalized: Record<string, unknown> = { actionKind };
  for (const key of canonicalKeys) {
    const val = payload[key];
    if (val !== undefined) normalized[key] = val;
  }
  return sha256Hex(JSON.stringify(normalized));
}

export function appendMcpAuditEntry(
  workspace: BeeloftDatabase,
  entry: Omit<McpAuditEntry, 'id' | 'at'> & { at?: string }
): void {
  const at = entry.at || new Date().toISOString();
  const list = Array.isArray(workspace.mcpAuditLog) ? workspace.mcpAuditLog : [];
  list.unshift({
    id: `mcp-${Date.parse(at) || Date.now()}-${Math.floor(Math.random() * 100000)}`,
    at,
    tool: entry.tool,
    scope: entry.scope,
    blogId: entry.blogId,
    status: entry.status,
    authMethod: entry.authMethod,
    detail: entry.detail.slice(0, 240)
  });
  workspace.mcpAuditLog = list.slice(0, MAX_MCP_AUDIT_LOG);
}
