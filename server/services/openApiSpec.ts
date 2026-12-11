/**
 * Live OpenAPI 3.1.0 specification for ChatGPT Custom GPT Actions, n8n, LangChain,
 * and automated HTTP clients integrating with Voution.
 */
export function buildOpenApiSpec(baseUrl = 'https://voution.com'): Record<string, unknown> {
  const origin = baseUrl.replace(/\/+$/, '');
  return {
    openapi: '3.1.0',
    info: {
      title: 'Voution AI Agent & Automation API',
      version: '2.1.0',
      description:
        'Multi-channel social analytics, UMKM Command Center (monthly goal pace + Weekly Action Brief), Content Pillar Intelligence, Cross-Channel Mirror Comparison, Planner scheduling, Proactive Alerts, Reports, and strict Human-in-the-Loop approval queues. Also available as a Remote MCP Server (Streamable HTTP JSON-RPC 2.0) at /mcp.'
    },
    servers: [{ url: origin, description: 'Production Cloudflare Edge' }],
    security: [{ BearerAuth: [] }, { McAuthHeader: [] }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Voution API token from Settings -> API, MCP & 2FA.'
        },
        McAuthHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'X-Mc-Auth',
          description: 'Alternative header carrying the same Voution API token.'
        }
      }
    },
    paths: {
      '/api/v2/settings/brands': {
        get: {
          operationId: 'listBrands',
          summary: 'List accessible brands and channel connection statuses',
          responses: { '200': { description: 'Brand list' }, '401': { description: 'Authentication required' } }
        }
      },
      '/api/v2/evolution/summary': {
        get: {
          operationId: 'getEvolutionSummary',
          summary: 'Get Brand Summary (with Command Center, Goals/Pace, Action Brief, Content Pillars, and Mirror Comparison) or single-channel summary',
          parameters: [
            { name: 'blogId', in: 'query', required: true, schema: { type: 'integer' } },
            { name: 'network', in: 'query', required: false, schema: { type: 'string', default: 'brandSummary' } },
            { name: 'days', in: 'query', required: false, schema: { type: 'integer', default: 30, minimum: 1, maximum: 365 } }
          ],
          responses: { '200': { description: 'Canonical analytics summary' }, '401': { description: 'Unauthorized' } }
        }
      },
      '/api/v2/evolution/deep-dive': {
        get: {
          operationId: 'getChannelDeepDive',
          summary: 'Get single-channel deep-dive (Posts/Reels/Stories, demographics, Explore Insights, best posting time, auto-hashtags, like-for-like Compare Period)',
          parameters: [
            { name: 'blogId', in: 'query', required: true, schema: { type: 'integer' } },
            { name: 'network', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'days', in: 'query', required: false, schema: { type: 'integer', default: 30 } },
            { name: 'compare', in: 'query', required: false, schema: { type: 'string', enum: ['previous', 'none'], default: 'previous' } }
          ],
          responses: { '200': { description: 'Deep-dive payload' }, '401': { description: 'Unauthorized' } }
        }
      },
      '/api/v2/brands/{blogId}/goals': {
        put: {
          operationId: 'updateMonthlyGoals',
          summary: 'Update monthly goals (posts, reach, net followers, clicks) atomically',
          parameters: [{ name: 'blogId', in: 'path', required: true, schema: { type: 'integer' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    postsTarget: { type: ['integer', 'null'] },
                    reachTarget: { type: ['integer', 'null'] },
                    followersDeltaTarget: { type: ['integer', 'null'] },
                    clicksTarget: { type: ['integer', 'null'] }
                  }
                }
              }
            }
          },
          responses: { '200': { description: 'Updated goals' }, '400': { description: 'Invalid input' } }
        }
      },
      '/api/v2/brands/{blogId}/pillars': {
        put: {
          operationId: 'updateContentPillars',
          summary: 'Customize content pillar keyword rules or reset to bilingual UMKM defaults',
          parameters: [{ name: 'blogId', in: 'path', required: true, schema: { type: 'integer' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    resetToDefault: { type: 'boolean' },
                    pillars: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['label', 'keywords'],
                        properties: {
                          id: { type: 'string' },
                          label: { type: 'string' },
                          keywords: { type: 'array', items: { type: 'string' } },
                          color: { type: 'string' }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          responses: { '200': { description: 'Updated pillar rules' } }
        }
      },
      '/api/v2/brands/{blogId}/sync': {
        post: {
          operationId: 'syncBrandChannel',
          summary: 'Trigger rate-limited single-channel live metrics sync (atomic commit)',
          parameters: [
            { name: 'blogId', in: 'path', required: true, schema: { type: 'integer' } },
            { name: 'network', in: 'query', required: false, schema: { type: 'string' } }
          ],
          responses: { '200': { description: 'Sync summary' }, '429': { description: 'Rate limit exceeded' } }
        }
      },
      '/api/v2/brands/{blogId}/alerts/config': {
        get: {
          operationId: 'getAlertConfig',
          summary: 'Read proactive viral/drop/health alert configuration',
          parameters: [{ name: 'blogId', in: 'path', required: true, schema: { type: 'integer' } }],
          responses: { '200': { description: 'Alert config' } }
        },
        put: {
          operationId: 'updateAlertConfig',
          summary: 'Update proactive alert thresholds and SSRF-validated public HTTPS webhook URL',
          parameters: [{ name: 'blogId', in: 'path', required: true, schema: { type: 'integer' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    enabled: { type: 'boolean' },
                    viralBreakout: { type: 'boolean' },
                    viralMultiplier: { type: 'number', minimum: 1.5, maximum: 10 },
                    reachDrop: { type: 'boolean' },
                    syncHealth: { type: 'boolean' },
                    postingGapDays: { type: ['integer', 'null'], minimum: 3, maximum: 30 },
                    emailEnabled: { type: 'boolean' },
                    webhookUrl: { type: ['string', 'null'], format: 'uri' }
                  }
                }
              }
            }
          },
          responses: { '200': { description: 'Saved config' }, '400': { description: 'Validation / SSRF error' } }
        }
      },
      '/api/v2/planner/posts': {
        get: {
          operationId: 'listPlannerPosts',
          summary: 'List planner posts for a brand',
          parameters: [{ name: 'blogId', in: 'query', required: true, schema: { type: 'integer' } }],
          responses: { '200': { description: 'Planner posts list' } }
        },
        post: {
          operationId: 'createPlannerPost',
          summary:
            'Create a DRAFT or SCHEDULED post (API tokens always create DRAFT; scheduling and publishing need human review)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['blogId', 'text', 'networks', 'scheduledAt'],
                  properties: {
                    blogId: { type: 'integer' },
                    text: { type: 'string' },
                    firstComment: { type: 'string' },
                    networks: { type: 'array', items: { type: 'string' } },
                    scheduledAt: { type: 'string' },
                    status: { type: 'string', enum: ['DRAFT', 'SCHEDULED'], default: 'DRAFT' }
                  }
                }
              }
            }
          },
          responses: { '200': { description: 'Created post' }, '400': { description: 'Validation error' } }
        }
      },
      '/api/v2/tasks': {
        get: {
          operationId: 'listApprovalTasks',
          summary: 'Inspect ReviewTask human approval queue and status',
          parameters: [{ name: 'blogId', in: 'query', required: false, schema: { type: 'integer' } }],
          responses: { '200': { description: 'Tasks list' } }
        }
      },
      '/api/v2/notifications': {
        get: {
          operationId: 'listNotifications',
          summary: 'Read in-app proactive alerts and system notifications',
          responses: { '200': { description: 'Notifications list' } }
        }
      },
      '/api/v2/planner/capabilities': {
        get: {
          operationId: 'getPlannerCapabilities',
          summary: 'List live publishing capabilities across all 11 supported networks',
          responses: { '200': { description: 'Per-network publishing capability matrix' } }
        }
      },
      '/api/v2/planner/bulk-import': {
        post: {
          operationId: 'bulkImportPlannerCsv',
          summary: 'Validate (dryRun) or import up to 100 DRAFT/SCHEDULED posts from RFC 4180 CSV',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['csv'],
                  properties: {
                    blogId: { type: 'integer' },
                    csv: { type: 'string' },
                    dryRun: { type: 'boolean', default: false },
                    defaultStatus: { type: 'string', enum: ['DRAFT', 'SCHEDULED'], default: 'DRAFT' }
                  }
                }
              }
            }
          },
          responses: { '200': { description: 'Validation summary and imported posts' } }
        }
      },
      '/api/v2/planner/ideas': {
        get: {
          operationId: 'listPlannerIdeas',
          summary: 'List Idea Board items for a brand',
          parameters: [{ name: 'blogId', in: 'query', required: false, schema: { type: 'integer' } }],
          responses: { '200': { description: 'Idea board items' } }
        },
        post: {
          operationId: 'createPlannerIdea',
          summary: 'Create a new Idea Board card (BACKLOG, WRITING, READY, SCHEDULED)',
          responses: { '200': { description: 'Created idea card' } }
        }
      },
      '/api/v2/media/capabilities': {
        get: {
          operationId: 'getMediaCapabilities',
          summary: 'Check whether Cloudflare R2 multipart uploads (up to 1 GB) are active',
          responses: { '200': { description: 'Media storage and multipart upload limits' } }
        }
      },
      '/api/v2/media/multipart/init': {
        post: {
          operationId: 'initMultipartMediaUpload',
          summary: 'Start a multipart media upload up to 1 GB (R2 or self-hosted VPS media server)',
          responses: {
            '200': { description: 'Signed HMAC uploadToken and uploadId' },
            '501': { description: 'Large media storage backend not configured' }
          }
        }
      },
      '/api/v2/media/{id}/meta': {
        get: {
          operationId: 'getMediaMetadata',
          summary: 'Inspect VPS media probe metadata, ffmpeg transcode status, and JPEG thumbnail URL',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Media processing and codec metadata' } }
        }
      },
      '/api/v2/media/{id}/process': {
        post: {
          operationId: 'processMediaVideo',
          summary: 'Trigger ffmpeg H.264/AAC auto-transcode and JPEG poster thumbnail extraction on VPS media server',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Completed media metadata when wait=true' },
            '202': { description: 'Video queued for background ffmpeg processing' }
          }
        }
      },
      '/api/v2/inbox/threads': {
        get: {
          operationId: 'listInboxThreads',
          summary: 'List Unified Inbox threads for a brand (incl. FB Messenger, IG Story replies, handoff filter)',
          parameters: [
            { name: 'blogId', in: 'query', required: true, schema: { type: 'integer' } },
            { name: 'status', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'network', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'subtype', in: 'query', required: false, schema: { type: 'string' } },
            { name: 'handoff', in: 'query', required: false, schema: { type: 'string' } }
          ],
          responses: { '200': { description: 'Inbox threads' } }
        }
      },
      '/api/v2/inbox/knowledge': {
        get: {
          operationId: 'listInboxKnowledge',
          summary: 'List brand Knowledge Base documents (FAQ, catalog, policy, PDF text) and AI Reply Agent settings',
          parameters: [{ name: 'blogId', in: 'query', required: true, schema: { type: 'integer' } }],
          responses: { '200': { description: 'Knowledge documents and AI agent config' } }
        },
        post: {
          operationId: 'createInboxKnowledge',
          summary: 'Add a Knowledge Base document or upload plain-text/uncompressed PDF for AI Reply Agent citations',
          responses: { '200': { description: 'Created knowledge entry' } }
        }
      },
      '/api/v2/inbox/threads/{id}/draft-ai': {
        post: {
          operationId: 'draftInboxAiReply',
          summary: 'Generate a knowledge-grounded AI reply draft with citations, confidence badge, and human-handoff suggestion',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'AI reply draft and retrieved citations' } }
        }
      },
      '/api/v2/inbox/threads/{id}/handoff': {
        patch: {
          operationId: 'updateInboxThreadHandoff',
          summary: 'Set human-handoff state (BOT_READY, NEEDS_HUMAN, HUMAN_ACTIVE) on an inbox thread',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Updated inbox thread' } }
        }
      },
      '/api/v2/advertising/campaigns': {
        get: {
          operationId: 'listAdCampaigns',
          summary: 'List ad campaigns with window-scoped metrics',
          parameters: [
            { name: 'blogId', in: 'query', required: true, schema: { type: 'integer' } },
            { name: 'days', in: 'query', required: false, schema: { type: 'integer', default: 30 } }
          ],
          responses: { '200': { description: 'Campaign list' } }
        }
      },
      '/api/v2/reports/history': {
        get: {
          operationId: 'listReportHistory',
          summary: 'List archived PDF/CSV reports for a brand',
          parameters: [{ name: 'blogId', in: 'query', required: true, schema: { type: 'integer' } }],
          responses: { '200': { description: 'Archived reports' } }
        }
      },
      '/.well-known/oauth-protected-resource': {
        get: {
          operationId: 'getOAuthProtectedResourceMetadata',
          summary: 'RFC 9728 OAuth 2.1 Protected Resource Metadata for Remote MCP discovery',
          security: [],
          responses: { '200': { description: 'Protected resource metadata JSON' } }
        }
      },
      '/.well-known/oauth-authorization-server': {
        get: {
          operationId: 'getOAuthAuthorizationServerMetadata',
          summary: 'RFC 8414 OAuth 2.1 Authorization Server Metadata (PKCE S256 + Dynamic Client Registration)',
          security: [],
          responses: { '200': { description: 'Authorization server metadata JSON' } }
        }
      },
      '/oauth/register': {
        post: {
          operationId: 'registerMcpOAuthClient',
          summary: 'RFC 7591 Dynamic Client Registration for 1-click Claude, ChatGPT, and Cursor MCP setup',
          security: [],
          responses: {
            '201': { description: 'Issued dynamic client_id and optional client_secret' },
            '400': { description: 'Invalid redirect_uri or client metadata' }
          }
        }
      },
      '/oauth/authorize': {
        get: {
          operationId: 'startMcpOAuthAuthorize',
          summary: 'Start OAuth 2.1 Authorization Code + PKCE (S256) browser consent flow',
          security: [],
          responses: { '302': { description: 'Redirect to Voution human consent screen (/oauth/consent)' } }
        }
      },
      '/oauth/token': {
        post: {
          operationId: 'exchangeMcpOAuthToken',
          summary: 'Exchange authorization_code (PKCE S256) or refresh_token (rotating) for Bearer tokens',
          security: [],
          responses: {
            '200': { description: 'Issued Bearer access_token and rotating refresh_token' },
            '400': { description: 'invalid_grant or unsupported_grant_type' }
          }
        }
      },
      '/oauth/revoke': {
        post: {
          operationId: 'revokeMcpOAuthToken',
          summary: 'RFC 7009 token revocation endpoint for OAuth 2.1 MCP tokens',
          security: [],
          responses: { '200': { description: 'Revocation acknowledged' } }
        }
      },
      '/api/v2/mcp/oauth/grants': {
        get: {
          operationId: 'listMcpOAuthGrants',
          summary: 'List connected OAuth 2.1 AI agent grants on the authenticated account',
          responses: { '200': { description: 'Connected OAuth 2.1 MCP grants' } }
        }
      },
      '/mcp': {
        post: {
          operationId: 'mcpJsonRpc',
          summary: 'Model Context Protocol (MCP) Streamable HTTP JSON-RPC 2.0 endpoint (OAuth 2.1 PKCE or Bearer token, 18 tools + 3 prompts + 6-gate human approval flow)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['jsonrpc', 'method'],
                  properties: {
                    jsonrpc: { type: 'string', enum: ['2.0'] },
                    id: { type: ['string', 'integer', 'null'] },
                    method: { type: 'string' },
                    params: { type: 'object' }
                  }
                }
              }
            }
          },
          responses: {
            '200': { description: 'JSON-RPC 2.0 response' },
            '401': { description: 'Authentication required' },
            '429': { description: 'Rate limit exceeded' }
          }
        }
      }
    }
  };
}
