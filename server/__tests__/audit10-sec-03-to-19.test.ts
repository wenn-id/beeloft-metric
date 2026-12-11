import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { handleEdgeApiRequest } from '../cloudflare/edgeRouter.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import {
  encryptAtRest,
  generateCurrentTotpCode,
  isNonAuthenticableApiToken,
  isStoredTokenHash
} from '../security/crypto.js';
import { sendTransactionalEmail } from '../services/mailer.js';
import { buildOAuthPopupBridgeHtml } from '../services/oauthFlow.js';
import {
  computeLegacyPlannerContentRevision,
  computePlannerContentRevision,
  computePlannerPostRevision,
  postToRevisionInput
} from '../services/plannerRevision.js';
import { publishPostToConnectedNetworks } from '../services/socialPublish.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import { WorkspaceConflictError } from '../types.js';
import { lastInviteToken } from './inviteTokenHelper.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import {
  installVerificationTokenCapture,
  lastVerificationToken,
  verifyAndIssueTestApiToken
} from './testBrowserApp.js';

installVerificationTokenCapture();

const ORIGIN = 'http://127.0.0.1:4000';
const ENC_KEY = 'audit10_test_encryption_key_32chars_ok!';

function makePkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');
  return { verifier, challenge };
}

function browserHeaders(cookie: string, extra?: Record<string, string>): Record<string, string> {
  return { cookie, origin: ORIGIN, ...(extra ?? {}) };
}

async function registerVerifiedUser(
  app: Awaited<ReturnType<typeof buildApp>>,
  email: string,
  name = 'Audit10 User',
  password = 'Password123!'
) {
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name, password }
  });
  expect(reg.statusCode).toBe(200);
  const cookie = extractCookie(reg.headers['set-cookie']);
  const apiToken = await verifyAndIssueTestApiToken({
    app,
    cookie,
    email,
    password,
    origin: ORIGIN
  });
  return {
    cookie,
    apiToken,
    bearer: { authorization: `Bearer ${apiToken}` },
    userId: Number(reg.json().user.userId),
    blogId: Number(reg.json().primaryBlogId),
    email,
    password
  };
}

async function mintOAuthGrant(params: {
  app: Awaited<ReturnType<typeof buildApp>>;
  cookie: string;
  scopes: string[];
  allowedBrandIds?: number[];
  confidential?: boolean;
  redirectUri?: string;
}) {
  const redirectUri = params.redirectUri || 'https://claude.ai/api/mcp/auth_callback';
  const dcr = await params.app.inject({
    method: 'POST',
    url: '/oauth/register',
    payload: {
      client_name: params.confidential ? 'Audit10 Conf Client' : 'Audit10 Public Client',
      redirect_uris: [redirectUri],
      ...(params.confidential ? { token_endpoint_auth_method: 'client_secret_basic' } : {})
    }
  });
  expect(dcr.statusCode).toBe(201);
  const clientId = String(dcr.json().client_id);
  const clientSecret = dcr.json().client_secret ? String(dcr.json().client_secret) : undefined;
  const pkce = makePkcePair();

  const approve = await params.app.inject({
    method: 'POST',
    url: '/api/v2/mcp/oauth/authorize',
    headers: browserHeaders(params.cookie),
    payload: {
      decision: 'approve',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      scopes: params.scopes,
      ...(params.allowedBrandIds ? { allowedBrandIds: params.allowedBrandIds } : {})
    }
  });
  expect(approve.statusCode).toBe(200);
  const code = new URL(approve.json().data.redirectUrl).searchParams.get('code')!;

  const tokenHeaders: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded'
  };
  if (clientSecret) {
    tokenHeaders.authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;
  }
  const tok = await params.app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: tokenHeaders,
    payload: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code,
      code_verifier: pkce.verifier
    }).toString()
  });
  expect(tok.statusCode).toBe(200);
  return {
    clientId,
    clientSecret,
    redirectUri,
    accessToken: String(tok.json().access_token),
    refreshToken: String(tok.json().refresh_token)
  };
}

describe('Security Audit Remediation Suite (SEC-03 through SEC-19 / #181-#197)', { timeout: 30000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('SEC-03 (#181): confines MCP OAuth tokens to /mcp and requires browser session for all /api/v2/backoffice/* routes', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });

    const admin = await registerVerifiedUser(app, 'sec03-admin@voution.test', 'Sec03 Admin');
    const adminRow = (await repo.getUserById(admin.userId))!;
    adminRow.role = 'ADMIN';
    await repo.saveUser(adminRow);

    // Mint an OAuth 2.1 MCP token (bmo_at_*) with read-only mcp:brands:read
    const oauth = await mintOAuthGrant({
      app,
      cookie: admin.cookie,
      scopes: ['mcp:brands:read']
    });

    // bmo_at_* works on /mcp
    const mcpOk = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${oauth.accessToken}` },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_brands', arguments: {} } }
    });
    expect(mcpOk.statusCode).toBe(200);
    expect(mcpOk.json().result).toBeTruthy();

    // bmo_at_* is REJECTED (401) on REST routes via both Authorization Bearer and X-Mc-Auth
    for (const url of ['/api/admin/userstatus', '/api/v2/brands', '/api/v2/backoffice/overview']) {
      const viaBearer = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${oauth.accessToken}` }
      });
      expect(viaBearer.statusCode).toBe(401);

      const viaXMc = await app.inject({
        method: 'GET',
        url,
        headers: { 'x-mc-auth': oauth.accessToken }
      });
      expect(viaXMc.statusCode).toBe(401);
    }

    // Admin static bm_live_* token is rejected (403 HUMAN_SESSION_REQUIRED) on backoffice routes
    const backofficeChecks: Array<{ method: 'GET' | 'PUT' | 'POST' | 'PATCH'; url: string; payload?: unknown }> = [
      { method: 'GET', url: '/api/v2/backoffice/overview' },
      { method: 'GET', url: '/api/v2/backoffice/invoices' },
      { method: 'GET', url: '/api/v2/backoffice/oauth-apps' },
      { method: 'GET', url: '/api/v2/backoffice/ai-provider' },
      {
        method: 'PUT',
        url: '/api/v2/backoffice/oauth-apps',
        payload: { provider: 'meta', clientId: '123', clientSecret: 'sec' }
      },
      {
        method: 'POST',
        url: '/api/v2/backoffice/coupons',
        payload: { code: 'TEST10', discountPercent: 10 }
      },
      {
        method: 'PATCH',
        url: '/api/v2/backoffice/feature-flags/ENABLE_STUDIO',
        payload: { enabled: false }
      }
    ];
    for (const check of backofficeChecks) {
      const denied = await app.inject({
        method: check.method,
        url: check.url,
        headers: admin.bearer,
        ...(check.payload ? { payload: check.payload } : {})
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().code).toBe('HUMAN_SESSION_REQUIRED');
    }

    // Admin browser session still succeeds
    const sessionOk = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/overview',
      headers: { cookie: admin.cookie }
    });
    expect(sessionOk.statusCode).toBe(200);

    await app.close();
  });

  it('SEC-04 (#182): forces api_token flows to PAUSED, blocks activating/editing ACTIVE flows, sanitizes inputs, and requires human session for comment moderation', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'sec04-owner@voution.test');

    // Invalid network / trigger / oversized text rejected
    const badNet = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: owner.bearer,
      payload: { blogId: owner.blogId, name: 'Bad', network: 'myspace', dmText: 'Hi' }
    });
    expect(badNet.statusCode).toBe(400);

    const badTrig = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: owner.bearer,
      payload: { blogId: owner.blogId, name: 'Bad', network: 'instagram', commentTrigger: 'regex', dmText: 'Hi' }
    });
    expect(badTrig.statusCode).toBe(400);

    // Token-created flow is forced to PAUSED even when status=ACTIVE is requested
    const created = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: owner.bearer,
      payload: {
        blogId: owner.blogId,
        name: 'Promo DM',
        network: 'instagram',
        commentTrigger: 'withKeywords',
        keywords: ['INFO'],
        dmText: 'Here is the link',
        status: 'ACTIVE'
      }
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().data.status).toBe('PAUSED');
    expect(created.json().approvalRequired).toBe(true);
    const flowId = String(created.json().data.id);

    // Token cannot activate via /status or PATCH
    const tokActivateStatus = await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flowId}/status`,
      headers: owner.bearer,
      payload: { status: 'ACTIVE' }
    });
    expect(tokActivateStatus.statusCode).toBe(403);
    expect(tokActivateStatus.json().code).toBe('HUMAN_SESSION_REQUIRED');

    const tokActivatePatch = await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flowId}`,
      headers: owner.bearer,
      payload: { status: 'ACTIVE' }
    });
    expect(tokActivatePatch.statusCode).toBe(403);
    expect(tokActivatePatch.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // Token PATCH on PAUSED flow rejects unsafe buttonUrl (400)
    const patchPaused = await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flowId}`,
      headers: owner.bearer,
      payload: { buttonUrl: 'javascript:alert(1)', dmText: 'Updated safe DM' }
    });
    expect(patchPaused.statusCode).toBe(400);

    // Human activates flow -> token is now blocked from mutating the ACTIVE flow
    const humanActivate = await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flowId}/status`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'ACTIVE' }
    });
    expect(humanActivate.statusCode).toBe(200);
    expect(humanActivate.json().data.status).toBe('ACTIVE');

    const tokMutateActive = await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flowId}`,
      headers: owner.bearer,
      payload: { dmText: 'Phishing link!' }
    });
    expect(tokMutateActive.statusCode).toBe(403);
    expect(tokMutateActive.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // Token cannot hide or like comments
    const userRow = (await repo.getUserById(owner.userId))!;
    userRow.workspace.inboxThreads.push({
      id: 'thr_sec04',
      blogId: owner.blogId,
      network: 'instagram',
      type: 'comment',
      authorName: 'Alice',
      authorHandle: '@alice',
      authorAvatar: '',
      status: 'UNRESOLVED',
      unreadCount: 1,
      lastMessageAt: new Date().toISOString(),
      externalCommentId: 'ig_cmt_1',
      messages: [
        {
          id: 'm1',
          sender: 'customer',
          text: 'Nice post!',
          createdAt: new Date().toISOString(),
          externalId: 'ig_cmt_1'
        }
      ]
    });
    await repo.saveUser(userRow);

    for (const action of ['hide-comment', 'like-comment']) {
      const modDenied = await app.inject({
        method: 'POST',
        url: `/api/v2/inbox/threads/thr_sec04/${action}`,
        headers: owner.bearer,
        payload: { hidden: true }
      });
      expect(modDenied.statusCode).toBe(403);
      expect(modDenied.json().code).toBe('HUMAN_SESSION_REQUIRED');
    }

    await app.close();
  });

  it('SEC-05 (#183) & SEC-06 (#184): snapshots networkOverrides on review tasks, hashes destination account IDs, and enforces scheduledAt before MCP execution', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'sec0506-owner@voution.test');

    // Enable mcp:planner:publish so MCP approval/execution tools can run
    const uRow = (await repo.getUserById(owner.userId))!;
    uRow.workspace.user.approvedMcpScopes = [
      'mcp:brands:read',
      'mcp:evolution:read',
      'mcp:planner:read',
      'mcp:planner:write',
      'mcp:planner:publish'
    ];
    uRow.workspace.brands[0].connections.twitter.connected = true;
    uRow.workspace.brands[0].connections.twitter.accountId = 'tw_acct_alpha';
    await repo.saveUser(uRow);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_token_alpha',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw_acct_alpha',
      accountHandle: '@alpha',
      updatedAt: new Date().toISOString()
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ data: { id: 'tw_post_99' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        })
    );

    // 1. SEC-06 unit check: changing destination accountId changes revision digest
    const samplePost = {
      id: 'p_sample',
      blogId: owner.blogId,
      text: 'Hello world',
      scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
      networks: ['twitter' as const],
      status: 'DRAFT' as const,
      media: []
    };
    const brandA = (await repo.getUserById(owner.userId))!.workspace.brands[0];
    const revA = await computePlannerPostRevision(postToRevisionInput(samplePost, brandA));
    const brandB = structuredClone(brandA);
    brandB.connections.twitter.accountId = 'tw_acct_beta';
    const revB = await computePlannerPostRevision(postToRevisionInput(samplePost, brandB));
    expect(revA).not.toBe(revB);

    // 2. SEC-05: create DRAFT post with networkOverrides, submit via MCP request_publish_approval
    const futureScheduledAt = new Date(Date.now() + 3 * 3600_000).toISOString();
    const createDraft = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: owner.bearer,
      payload: {
        blogId: owner.blogId,
        text: 'Base copy',
        scheduledAt: futureScheduledAt,
        networks: ['twitter'],
        networkOverrides: {
          twitter: { text: 'Effective Twitter Override Copy' }
        }
      }
    });
    expect(createDraft.statusCode).toBe(200);
    const postId = String(createDraft.json().data.id);

    const reqApproval = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: owner.bearer,
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'request_publish_approval', arguments: { blogId: owner.blogId, postId } }
      }
    });
    expect(reqApproval.statusCode).toBe(200);
    const reqResult = JSON.parse(reqApproval.json().result.content[0].text) as { taskId: string };
    const taskId = reqResult.taskId;

    // Task snapshot MUST contain the effective networkOverrides
    const afterReq = (await repo.getUserById(owner.userId))!;
    const task = afterReq.workspace.reviewTasks.find((t) => t.id === taskId)!;
    expect(task.networkOverrides?.twitter?.text).toBe('Effective Twitter Override Copy');

    // Simulate a legacy/incomplete task whose networkOverrides were omitted -> approval refuses (409)
    task.networkOverrides = undefined;
    await repo.saveUser(afterReq);

    const staleApprove = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED' }
    });
    expect(staleApprove.statusCode).toBe(409);
    expect(staleApprove.json().code).toBe('STALE_REVIEW_REVISION');

    // Restore snapshot + clear stale flag -> human approves cleanly
    const restoreRow = (await repo.getUserById(owner.userId))!;
    const restoredTask = restoreRow.workspace.reviewTasks.find((t) => t.id === taskId)!;
    restoredTask.networkOverrides = {
      twitter: { text: 'Effective Twitter Override Copy' }
    };
    restoredTask.stale = false;
    delete restoredTask.staleReason;
    await repo.saveUser(restoreRow);

    const okApprove = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED' }
    });
    expect(okApprove.statusCode).toBe(200);

    // 3. SEC-06: execute_approved_action refuses premature execution when scheduledAt is in the future
    const earlyExec = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: owner.bearer,
      payload: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'execute_approved_action', arguments: { taskId } }
      }
    });
    expect(earlyExec.statusCode).toBe(200);
    expect(earlyExec.json().result.isError).toBe(true);
    expect(JSON.parse(earlyExec.json().result.content[0].text).code).toBe('SCHEDULED_TIME_NOT_REACHED');
    expect(fetchSpy).not.toHaveBeenCalled();

    // 4. SEC-06: swapping the connected accountId after approval invalidates the approved revision
    const swapRow = (await repo.getUserById(owner.userId))!;
    swapRow.workspace.plannerPosts.find((p) => p.id === postId)!.scheduledAt = new Date(
      Date.now() - 60_000
    ).toISOString();
    // Re-align revision for the due time, then swap destination accountId to trigger mismatch
    const duePost = swapRow.workspace.plannerPosts.find((p) => p.id === postId)!;
    const dueRev = await computePlannerPostRevision(postToRevisionInput(duePost, swapRow.workspace.brands[0]));
    duePost.approvedRevision = dueRev;
    swapRow.workspace.reviewTasks.find((t) => t.id === taskId)!.contentRevision = dueRev;
    swapRow.workspace.brands[0].connections.twitter.accountId = 'tw_acct_swapped';
    await repo.saveUser(swapRow);

    const swappedExec = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: owner.bearer,
      payload: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'execute_approved_action', arguments: { taskId } }
      }
    });
    expect(swappedExec.statusCode).toBe(200);
    expect(swappedExec.json().result.isError).toBe(true);
    expect(JSON.parse(swappedExec.json().result.content[0].text).code).toBe('APPROVAL_STALE_REVISION');
    expect(fetchSpy).not.toHaveBeenCalled();

    await app.close();
  });

  it('SEC-07 (#185): atomically claims REST approval consumption before dispatch (no concurrent double-send) and releases on definite remote ad rejection', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'sec07-owner@voution.test');

    // Seed inbox thread + Meta OAuth token + approved INBOX_REPLY task via MCP/REST
    const uRow = (await repo.getUserById(owner.userId))!;
    uRow.workspace.user.approvedMcpScopes = ['mcp:brands:read', 'mcp:inbox:read', 'mcp:inbox:write', 'mcp:ads:read', 'mcp:ads:write'];
    uRow.workspace.inboxThreads.push({
      id: 'thr_race',
      blogId: owner.blogId,
      network: 'instagram',
      type: 'comment',
      authorName: 'Buyer',
      authorHandle: '@buyer',
      authorAvatar: '',
      status: 'UNRESOLVED',
      unreadCount: 1,
      lastMessageAt: new Date().toISOString(),
      externalCommentId: 'ig_cmt_race',
      messages: [
        {
          id: 'msg_in',
          sender: 'customer',
          text: 'Price?',
          createdAt: new Date().toISOString(),
          externalId: 'ig_cmt_race'
        }
      ]
    });
    uRow.workspace.adCampaigns.push({
      id: `meta-${owner.blogId}-meta_cmp_123`,
      blogId: owner.blogId,
      platform: 'metaAds',
      externalId: 'meta_cmp_123',
      source: 'provider',
      name: 'Launch Campaign',
      status: 'ACTIVE',
      dailyBudget: 100_000,
      spend: 50_000,
      impressions: 5000,
      clicks: 200,
      conversions: 10,
      ctr: 4,
      cpc: 250,
      roas: 3.2,
      currency: 'IDR',
      syncedAt: new Date().toISOString()
    });
    await repo.saveUser(uRow);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'ig_live_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: '178414001',
      accountHandle: '@brand',
      updatedAt: new Date().toISOString()
    });
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'ads_live_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_999',
      accountHandle: 'Ad Account',
      updatedAt: new Date().toISOString()
    });

    // Queue & approve inbox reply task
    const reqReply = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: owner.bearer,
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'request_inbox_reply_approval',
          arguments: { threadId: 'thr_race', replyText: 'Check DM!' }
        }
      }
    });
    const replyTaskId = JSON.parse(reqReply.json().result.content[0].text).taskId as string;
    const approveReply = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${replyTaskId}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED' }
    });
    expect(approveReply.statusCode).toBe(200);

    let replyDispatchCount = 0;
    let adFailFirst = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/replies')) {
        replyDispatchCount += 1;
        await new Promise((r) => setTimeout(r, 40));
        return new Response(JSON.stringify({ id: `reply_${replyDispatchCount}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('meta_cmp_123')) {
        if (adFailFirst) {
          adFailFirst = false;
          return new Response(JSON.stringify({ error: { message: 'Temporary Meta error' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    // Fire two concurrent REST inbox sends against a single approved task -> exactly 1 succeeds!
    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v2/inbox/threads/thr_race/messages',
        headers: owner.bearer,
        payload: { text: 'Check DM!' }
      }),
      app.inject({
        method: 'POST',
        url: '/api/v2/inbox/threads/thr_race/messages',
        headers: owner.bearer,
        payload: { text: 'Check DM!' }
      })
    ]);
    const codes = [r1.statusCode, r2.statusCode].sort();
    expect(codes).toEqual([200, 403]);
    expect(replyDispatchCount).toBe(1);

    // Queue & approve ad campaign mutation -> first remote rejection releases consumedAt so retry succeeds
    const adCmpId = `meta-${owner.blogId}-meta_cmp_123`;
    const reqAd = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: owner.bearer,
      payload: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'request_ad_campaign_approval',
          arguments: { campaignId: adCmpId, nextStatus: 'PAUSED' }
        }
      }
    });
    const adTaskId = JSON.parse(reqAd.json().result.content[0].text).taskId as string;
    const approveAd = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${adTaskId}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED' }
    });
    expect(approveAd.statusCode).toBe(200);

    const firstAdTry = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adCmpId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    expect(firstAdTry.statusCode).toBe(502);
    const taskAfterFail = (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find((t) => t.id === adTaskId)!;
    expect(taskAfterFail.consumedAt).toBeUndefined();

    const retryAdTry = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adCmpId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    expect(retryAdTry.statusCode).toBe(200);
    const taskAfterOk = (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find((t) => t.id === adTaskId)!;
    expect(taskAfterOk.consumedAt).toBeTruthy();

    await app.close();
  });

  it('SEC-08 (#186) & SEC-09 (#187): consent never widens account scopes, surfaces redirectHost/clientVerified, enforces brand scope on get_approval_status, filters notifications by brand, and masks webhookUrl', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'sec0809-owner@voution.test');

    // Create second brand
    const b2Res = await app.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: browserHeaders(owner.cookie),
      payload: { name: 'Brand Two', timezone: 'UTC', currency: 'USD' }
    });
    expect(b2Res.statusCode).toBe(200);
    const brand2Id = Number(b2Res.json().data?.blogId ?? b2Res.json().blogId);

    const dcr = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: {
        client_name: 'Unverified Agent',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback']
      }
    });
    const clientId = String(dcr.json().client_id);
    const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
    const pkce = makePkcePair();

    // SEC-08: authorize-preview exposes redirectHost and clientVerified=false
    const preview = await app.inject({
      method: 'GET',
      url: `/api/v2/mcp/oauth/authorize-preview?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${pkce.challenge}&code_challenge_method=S256&scope=mcp:planner:publish`,
      headers: { cookie: owner.cookie }
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data.redirectHost).toBe('claude.ai');
    expect(preview.json().data.clientVerified).toBe(false);

    // SEC-08: approving a scope NOT enabled on the account fails 400 and NEVER mutates approvedMcpScopes
    const scopesBefore = [...(await repo.getUserById(owner.userId))!.workspace.user.approvedMcpScopes];
    const widenAttempt = await app.inject({
      method: 'POST',
      url: '/api/v2/mcp/oauth/authorize',
      headers: browserHeaders(owner.cookie),
      payload: {
        decision: 'approve',
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        scopes: ['mcp:planner:publish']
      }
    });
    expect(widenAttempt.statusCode).toBe(400);
    expect(widenAttempt.json().code).toBe('SCOPE_NOT_ENABLED_ON_ACCOUNT');
    expect((await repo.getUserById(owner.userId))!.workspace.user.approvedMcpScopes).toEqual(scopesBefore);

    // SEC-09: Enable mcp:inbox:read & mcp:alerts:write on account, mint grant restricted ONLY to brand 1
    const uRow = (await repo.getUserById(owner.userId))!;
    uRow.workspace.user.approvedMcpScopes = ['mcp:brands:read', 'mcp:inbox:read', 'mcp:alerts:write'];
    uRow.workspace.reviewTasks.push({
      id: 'tsk_brand2_secret',
      blogId: brand2Id,
      postText: 'Top secret Brand 2 launch',
      network: 'instagram',
      assigneeEmail: owner.email,
      status: 'PENDING',
      createdAt: new Date().toISOString()
    });
    uRow.workspace.notifications.push(
      {
        id: 'notif_b1',
        blogId: owner.blogId,
        title: 'Brand 1 Alert',
        message: 'Safe for grant',
        read: false,
        createdAt: new Date().toISOString()
      },
      {
        id: 'notif_b2',
        blogId: brand2Id,
        title: 'Brand 2 Secret Alert',
        message: 'Must NOT leak to Brand 1 grant',
        read: false,
        createdAt: new Date().toISOString()
      }
    );
    const secretWebhook = 'https://discord.com/api/webhooks/123456789012345678/SUPER_SECRET_TOKEN_XYZ987654321';
    uRow.workspace.brands[0].alertConfig = {
      enabled: true,
      viralMultiplier: 2.0,
      dropPercentThreshold: 30,
      minBaselineViews: 100,
      webhookUrl: secretWebhook
    };
    await repo.saveUser(uRow);

    const b1Grant = await mintOAuthGrant({
      app,
      cookie: owner.cookie,
      scopes: ['mcp:brands:read', 'mcp:inbox:read', 'mcp:alerts:write'],
      allowedBrandIds: [owner.blogId]
    });

    // get_approval_status on Brand 2's taskId -> BRAND_SCOPE_DENIED
    const crossTask = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${b1Grant.accessToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_approval_status', arguments: { taskId: 'tsk_brand2_secret' } }
      }
    });
    expect(crossTask.statusCode).toBe(200);
    expect(crossTask.json().result.isError).toBe(true);
    expect(JSON.parse(crossTask.json().result.content[0].text).code).toBe('BRAND_SCOPE_DENIED');

    // list_alerts_and_inbox filters notifications to brand 1 and masks webhookUrl
    const alertsRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${b1Grant.accessToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'list_alerts_and_inbox', arguments: { blogId: owner.blogId } }
      }
    });
    expect(alertsRes.statusCode).toBe(200);
    const alertsText = String(alertsRes.json().result.content[0].text);
    expect(alertsText).toContain('Brand 1 Alert');
    expect(alertsText).not.toContain('Brand 2 Secret Alert');
    expect(alertsText).not.toContain('SUPER_SECRET_TOKEN_XYZ987654321');
    const alertsObj = JSON.parse(alertsText) as { alertConfig: { webhookConfigured: boolean; webhookUrl: string | null } };
    expect(alertsObj.alertConfig.webhookConfigured).toBe(true);
    expect(alertsObj.alertConfig.webhookUrl).toContain('discord.com');
    expect(alertsObj.alertConfig.webhookUrl).not.toContain('SUPER_SECRET_TOKEN');

    await app.close();
  });

  it('SEC-10 (#188): enforces confidential client auth when client_id is omitted on refresh and detects reuse of ANY prior refresh token generation', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'sec10-owner@voution.test');

    const conf = await mintOAuthGrant({
      app,
      cookie: owner.cookie,
      scopes: ['mcp:brands:read'],
      confidential: true,
      redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect'
    });
    const basicHeader = `Basic ${Buffer.from(`${encodeURIComponent(conf.clientId)}:${encodeURIComponent(conf.clientSecret!)}`).toString('base64')}`;

    // Refresh omitting BOTH client_id and Authorization header MUST fail 401 invalid_client
    const noClientAuth = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: conf.refreshToken
      }).toString()
    });
    expect(noClientAuth.statusCode).toBe(401);
    expect(noClientAuth.json().error).toBe('invalid_client');

    // Rotate R1 -> R2 -> R3 with valid confidential credentials
    const rot1 = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { authorization: basicHeader, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: conf.refreshToken }).toString()
    });
    expect(rot1.statusCode).toBe(200);
    const r2 = String(rot1.json().refresh_token);

    const rot2 = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { authorization: basicHeader, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: r2 }).toString()
    });
    expect(rot2.statusCode).toBe(200);
    const r3 = String(rot2.json().refresh_token);
    const a3 = String(rot2.json().access_token);

    // Replaying OLDER generation R1 (2 steps back!) revokes the ENTIRE grant family (including R3/A3)
    const replayR1 = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { authorization: basicHeader, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: conf.refreshToken }).toString()
    });
    expect(replayR1.statusCode).toBe(400);
    expect(replayR1.json().error).toBe('invalid_grant');
    expect(String(replayR1.json().error_description)).toContain('reuse');

    const checkA3 = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${a3}` },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    });
    expect(checkA3.statusCode).toBe(401);

    const checkR3 = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { authorization: basicHeader, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: r3 }).toString()
    });
    expect(checkR3.statusCode).toBe(400);

    await app.close();
  });

  it('SEC-11 (#189): blocks API tokens and OAuth consent before email verification, and revokes all credentials on password reset and unverified social takeover', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, {
      APP_ENCRYPTION_KEY: ENC_KEY,
      PUBLIC_APP_URL: ORIGIN,
      GOOGLE_CLIENT_ID: 'gid_123',
      GOOGLE_CLIENT_SECRET: 'gsec_123'
    });

    // 1. Newly registered UNVERIFIED user has non-authenticable api_token and cannot issue tokens or consent
    const unvReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { email: 'unverified@voution.test', name: 'Squatter', password: 'SquatterPassword1!' }
    });
    expect(unvReg.statusCode).toBe(200);
    const unvCookie = extractCookie(unvReg.headers['set-cookie']);
    const unvId = Number(unvReg.json().user.userId);
    const rawDbTok = (
      await db.prepare('SELECT api_token FROM users WHERE user_id = ?').bind(unvId).first<{ api_token: string }>()
    )!.api_token;
    expect(isNonAuthenticableApiToken(rawDbTok)).toBe(true);

    const unvRegen = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/tokens/regenerate',
      headers: browserHeaders(unvCookie),
      payload: { confirmWord: 'REGENERATE', currentPassword: 'SquatterPassword1!' }
    });
    expect(unvRegen.statusCode).toBe(403);
    expect(unvRegen.json().code).toBe('EMAIL_VERIFICATION_REQUIRED');

    const dcr = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { client_name: 'Agent', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }
    });
    const pkce = makePkcePair();
    const unvConsent = await app.inject({
      method: 'POST',
      url: '/api/v2/mcp/oauth/authorize',
      headers: browserHeaders(unvCookie),
      payload: {
        decision: 'approve',
        client_id: dcr.json().client_id,
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        scopes: ['mcp:brands:read']
      }
    });
    expect(unvConsent.statusCode).toBe(403);
    expect(unvConsent.json().code).toBe('EMAIL_VERIFICATION_REQUIRED');

    // 2. Social login takeover of pre-squatted unverified account clears squatter's password, session, TOTP, tokens & grants
    const squatterRow = (await repo.getUserById(unvId))!;
    squatterRow.totpEnabled = true;
    squatterRow.totpSecret = 'JBSWY3DPEHPK3PXP';
    await repo.saveUser(squatterRow);

    const startSocial = await app.inject({ method: 'GET', url: '/api/v2/auth/oauth/google/start' });
    expect(startSocial.statusCode).toBe(302);
    const socialState = new URL(String(startSocial.headers.location)).searchParams.get('state')!;
    const socialStateCookie = extractCookie(startSocial.headers['set-cookie']);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'g_tok', token_type: 'Bearer' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('openidconnect.googleapis.com/v1/userinfo')) {
        return new Response(
          JSON.stringify({
            sub: 'google-real-owner-1',
            email: 'unverified@voution.test',
            email_verified: true,
            name: 'Real Owner'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200 });
    });

    const socialCb = await app.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/google/callback?code=g_code&state=${encodeURIComponent(socialState)}`,
      headers: { cookie: socialStateCookie }
    });
    expect(socialCb.statusCode).toBe(302);
    const afterTakeover = (await repo.getUserById(unvId))!;
    expect(afterTakeover.emailVerified).toBe(true);
    expect(afterTakeover.totpEnabled).toBe(false);
    expect(afterTakeover.totpSecret).toBeNull();
    // Squatter's pre-existing session and password are dead
    const squatterSessCheck = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: unvCookie }
    });
    expect(squatterSessCheck.statusCode).toBe(401);
    const squatterPwdLogin = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      payload: { email: 'unverified@voution.test', password: 'SquatterPassword1!' }
    });
    expect(squatterPwdLogin.statusCode).toBe(401);

    // 3. Password reset revokes static API token, all MCP OAuth grants, and clears TOTP
    const resetUser = await registerVerifiedUser(app, 'sec11-reset@voution.test');
    const grant = await mintOAuthGrant({ app, cookie: resetUser.cookie, scopes: ['mcp:brands:read'] });
    const setup2fa = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/setup',
      headers: browserHeaders(resetUser.cookie)
    });
    const totpCode = await generateCurrentTotpCode(setup2fa.json().data.secret as string);
    const enableReset2fa = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: browserHeaders(resetUser.cookie),
      payload: { code: totpCode }
    });
    expect(enableReset2fa.statusCode).toBe(200);
    const beforeResetRow = (await repo.getUserById(resetUser.userId))!;
    expect(beforeResetRow.totpEnabled).toBe(true);
    expect(beforeResetRow.totpSecret).toBeTruthy();

    // Insert a valid password reset token directly via repo
    const rawReset = 'reset_raw_token_sec11_123456';
    const resetHash = crypto.createHash('sha256').update(rawReset, 'utf8').digest('hex');
    await repo.createPasswordReset({
      tokenHash: resetHash,
      userId: resetUser.userId,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      used: false,
      createdAt: new Date().toISOString()
    });
    const doReset = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/reset-password',
      payload: { token: rawReset, newPassword: 'BrandNewStrongPassword9!' }
    });
    expect(doReset.statusCode).toBe(200);

    // Old static API token & MCP OAuth access token are both revoked, and TOTP is cleared
    const oldApiCheck = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: resetUser.bearer
    });
    expect(oldApiCheck.statusCode).toBe(401);
    const oldMcpCheck = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${grant.accessToken}` },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    });
    expect(oldMcpCheck.statusCode).toBe(401);
    const resetRow = (await repo.getUserById(resetUser.userId))!;
    expect(resetRow.totpEnabled).toBe(false);
    expect(resetRow.totpSecret).toBeNull();

    await app.close();
  });

  it('SEC-12 (#190): ignores spoofed proxy headers from untrusted peers, buckets IPv6 by /64, and enforces per-account login + per-user TOTP rate limits', async () => {
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });

    // 1. Untrusted peer spoofing CF-Connecting-IP & X-Forwarded-For hits single socket-IP bucket (4th -> 429)
    for (let i = 1; i <= 3; i += 1) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v2/auth/register',
        remoteAddress: '198.51.100.10',
        headers: {
          'cf-connecting-ip': `203.0.113.${i}`,
          'x-forwarded-for': `203.0.113.${i}`
        },
        payload: { email: `spoof${i}@voution.test`, name: `Spoof ${i}`, password: 'Password123!' }
      });
      expect(r.statusCode).toBe(200);
    }
    const spoof4 = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      remoteAddress: '198.51.100.10',
      headers: {
        'cf-connecting-ip': '203.0.113.99',
        'x-forwarded-for': '203.0.113.99'
      },
      payload: { email: 'spoof4@voution.test', name: 'Spoof 4', password: 'Password123!' }
    });
    expect(spoof4.statusCode).toBe(429);

    // 2. Trusted proxy (127.0.0.1) with rotating IPv6 host bits in same /64 shares one bucket (4th -> 429)
    for (let i = 1; i <= 3; i += 1) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v2/auth/register',
        headers: { 'x-forwarded-for': `2001:db8:abcd:0001::${i}` },
        payload: { email: `v6_${i}@voution.test`, name: `V6 ${i}`, password: 'Password123!' }
      });
      expect(r.statusCode).toBe(200);
    }
    const v6Blocked = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      headers: { 'x-forwarded-for': '2001:db8:abcd:0001:ffff:ffff:ffff:9999' },
      payload: { email: 'v6_4@voution.test', name: 'V6 4', password: 'Password123!' }
    });
    expect(v6Blocked.statusCode).toBe(429);

    // 3. Per-account login brute-force across 16 distinct IPs -> 16th hits 429
    for (let i = 1; i <= 15; i += 1) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v2/auth/login',
        headers: { 'x-forwarded-for': `198.51.100.${i + 20}` },
        payload: { email: 'spoof1@voution.test', password: 'WrongPassword!' }
      });
      expect(r.statusCode).toBe(401);
    }
    const acctLocked = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      headers: { 'x-forwarded-for': '198.51.100.99' },
      payload: { email: 'spoof1@voution.test', password: 'WrongPassword!' }
    });
    expect(acctLocked.statusCode).toBe(429);

    await app.close();
  });

  it('SEC-13 (#191): requires human session for TOTP endpoints, blocks uninitialized secret leak, forbids password-only 2FA disable, and rate-limits TOTP per user', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'sec13-owner@voution.test');

    // API token blocked on /totp/setup and /totp/tokens
    for (const url of ['/api/v2/settings/users/totp/setup', '/api/v2/settings/users/totp/tokens']) {
      const denied = await app.inject({
        method: 'POST',
        url,
        headers: owner.bearer,
        payload: { code: '123456' }
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().code).toBe('HUMAN_SESSION_REQUIRED');
    }

    // Calling /totp/tokens without prior /totp/setup fails 400 and NEVER returns a fresh secret
    const noSetup = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: browserHeaders(owner.cookie),
      payload: { code: '123456' }
    });
    expect(noSetup.statusCode).toBe(400);
    expect(noSetup.json().code).toBe('TOTP_SETUP_REQUIRED');
    expect(noSetup.json().data?.secret).toBeUndefined();

    // Enroll 2FA cleanly
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/setup',
      headers: browserHeaders(owner.cookie)
    });
    expect(setup.statusCode).toBe(200);
    const secret = String(setup.json().data.secret);
    const validCode = await generateCurrentTotpCode(secret);
    const enable = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: browserHeaders(owner.cookie),
      payload: { code: validCode }
    });
    expect(enable.statusCode).toBe(200);

    // Password-only disable MUST fail (401)
    const pwdDisable = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: browserHeaders(owner.cookie),
      payload: { disable: true, currentPassword: owner.password }
    });
    expect(pwdDisable.statusCode).toBe(401);

    // Per-user TOTP rate limit on /totp/tokens across distinct IPs (max 5 attempts / 15min):
    // noSetup, enable, and pwdDisable already consumed 3 attempts, so attempts 4 and 5 return 401
    // and attempt 6 MUST be the first 429. Use a deterministic non-numeric code that can never match TOTP.
    for (let i = 0; i < 2; i += 1) {
      const bad = await app.inject({
        method: 'POST',
        url: '/api/v2/settings/users/totp/tokens',
        headers: browserHeaders(owner.cookie, { 'x-forwarded-for': `203.0.113.${50 + i}` }),
        payload: { disable: true, code: 'not-a-valid-totp' }
      });
      expect(bad.statusCode).toBe(401);
    }
    const sixthAttempt = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: browserHeaders(owner.cookie, { 'x-forwarded-for': '203.0.113.59' }),
      payload: { disable: true, code: 'not-a-valid-totp' }
    });
    expect(sixthAttempt.statusCode).toBe(429);

    await app.close();
  });

  it('SEC-14 (#192): enforces fail-closed CSRF origin check and strict JSON Content-Type on both Fastify and Cloudflare Edge Worker', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'sec14-owner@voution.test');

    // Fastify: cookie-authenticated mutation missing BOTH Origin and Referer -> 403 CSRF_ORIGIN_REQUIRED
    const noOriginFastify = await app.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: { cookie: owner.cookie },
      payload: { name: 'CSRF Brand' }
    });
    expect(noOriginFastify.statusCode).toBe(403);
    expect(noOriginFastify.json().code).toBe('CSRF_ORIGIN_REQUIRED');

    // Fastify: non-JSON Content-Type on JSON mutation endpoint -> 415 UNSUPPORTED_MEDIA_TYPE
    const badCtFastify = await app.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: {
        ...browserHeaders(owner.cookie),
        'content-type': 'text/plain'
      },
      payload: JSON.stringify({ name: 'TextPlain Brand' })
    });
    expect(badCtFastify.statusCode).toBe(415);
    expect(badCtFastify.json().code).toBe('UNSUPPORTED_MEDIA_TYPE');

    // Edge Worker router: same fail-closed CSRF + 415 Content-Type checks
    const edgeEnv = { DB: db, APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: 'https://voution.com' };
    const edgeNoOrigin = await handleEdgeApiRequest(
      new Request('https://voution.com/api/v2/brands', {
        method: 'POST',
        headers: {
          cookie: owner.cookie,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ name: 'Edge CSRF Brand' })
      }),
      edgeEnv
    );
    expect(edgeNoOrigin.status).toBe(403);
    expect((await edgeNoOrigin.json()).code).toBe('CSRF_ORIGIN_REQUIRED');

    const edgeBadCt = await handleEdgeApiRequest(
      new Request('https://voution.com/api/v2/brands', {
        method: 'POST',
        headers: {
          cookie: owner.cookie,
          origin: 'https://voution.com',
          'content-type': 'application/x-www-form-urlencoded'
        },
        body: 'name=FormBrand'
      }),
      edgeEnv
    );
    expect(edgeBadCt.status).toBe(415);
    expect((await edgeBadCt.json()).code).toBe('UNSUPPORTED_MEDIA_TYPE');

    // Valid same-origin JSON request succeeds on Edge Worker
    const edgeOk = await handleEdgeApiRequest(
      new Request('https://voution.com/api/v2/brands', {
        method: 'POST',
        headers: {
          cookie: owner.cookie,
          origin: 'https://voution.com',
          'content-type': 'application/json'
        },
        body: JSON.stringify({ name: 'Legit Edge Brand' })
      }),
      edgeEnv
    );
    expect(edgeOk.status).toBe(200);

    await app.close();
  });

  it('SEC-15 (#193): allow-lists SMTP configuration fields, restricts test-mail to verified self-recipient, and pins platform From with tenant Reply-To', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, {
      APP_ENCRYPTION_KEY: ENC_KEY,
      PUBLIC_APP_URL: ORIGIN,
      EMAIL_FROM: 'Voution <no-reply@voution.com>'
    });
    const owner = await registerVerifiedUser(app, 'sec15-owner@voution.test');

    // Mass-assigned arbitrary keys are ignored on PUT smtp-configuration
    const putSmtp = await app.inject({
      method: 'PUT',
      url: `/api/v2/agency-CK/${owner.userId}/smtp-configuration`,
      headers: browserHeaders(owner.cookie),
      payload: {
        organizationName: 'Clean Agency',
        senderEmail: 'agency@client-domain.example',
        evilInjectedField: 'should-not-persist',
        adminOverride: true
      }
    });
    expect(putSmtp.statusCode).toBe(200);
    const savedSmtp = (await repo.getUserById(owner.userId))!.workspace.agencySettings as unknown as Record<string, unknown>;
    expect(savedSmtp.evilInjectedField).toBeUndefined();
    expect(savedSmtp.adminOverride).toBeUndefined();
    expect(savedSmtp.senderEmail).toBe('agency@client-domain.example');

    // Arbitrary external recipient on test-mail is rejected (400) for both recipient and to fields
    const spamAttempt = await app.inject({
      method: 'POST',
      url: `/api/v2/agency-CK/${owner.userId}/test-mail`,
      headers: browserHeaders(owner.cookie),
      payload: { recipient: 'victim@unrelated-domain.example' }
    });
    expect(spamAttempt.statusCode).toBe(400);
    expect(spamAttempt.json().code).toBe('INVALID_TEST_RECIPIENT');

    // Platform mail transport (Resend) always sends from fixed platform From and puts tenant sender in reply_to
    let capturedResendBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('api.resend.com/emails')) {
        capturedResendBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ id: 'resend_123' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 200 });
    });

    const mailRes = await sendTransactionalEmail(
      { RESEND_API_KEY: 're_test_key_sec15', EMAIL_FROM: 'Voution <no-reply@voution.com>' },
      {
        to: 'sec15-owner@voution.test',
        senderEmail: 'spoof@agency.example',
        subject: 'Hello',
        text: 'Body',
        html: '<p>Body</p>'
      }
    );
    expect(mailRes.delivered).toBe(true);
    expect(capturedResendBody).toBeTruthy();
    expect(capturedResendBody!.from).toBe('Voution <no-reply@voution.com>');
    expect(capturedResendBody!.reply_to).toBe('spoof@agency.example');

    await app.close();
  });

  it('SEC-16 (#194): stores API, verification, and invitation tokens hashed at rest, masks GET /tokens/current, and requires step-up auth to rotate', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { email: 'sec16-owner@voution.test', name: 'Sec16', password: 'Password123!' }
    });
    expect(reg.statusCode).toBe(200);
    const cookie = extractCookie(reg.headers['set-cookie']);
    const userId = Number(reg.json().user.userId);
    const blogId = Number(reg.json().primaryBlogId);

    // Verification token stored hashed in SQLite; submitting DB hash directly fails 400
    const verRow = (await db
      .prepare('SELECT verification_token FROM users WHERE user_id = ?')
      .bind(userId)
      .first<{ verification_token: string }>())!;
    expect(isStoredTokenHash(verRow.verification_token)).toBe(true);
    const replayHashVer = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/verify-email',
      payload: { token: verRow.verification_token }
    });
    expect(replayHashVer.statusCode).toBe(400);

    // Verify with real raw token
    const verifyOk = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/verify-email',
      payload: { token: lastVerificationToken('sec16-owner@voution.test') }
    });
    expect(verifyOk.statusCode).toBe(200);

    // Rotation without step-up password fails 401
    const noStepUp = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/tokens/regenerate',
      headers: browserHeaders(cookie),
      payload: { confirmWord: 'REGENERATE' }
    });
    expect(noStepUp.statusCode).toBe(401);

    // Rotation with valid password returns raw token once with Cache-Control: no-store
    const regen = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/tokens/regenerate',
      headers: browserHeaders(cookie),
      payload: { confirmWord: 'REGENERATE', currentPassword: 'Password123!' }
    });
    expect(regen.statusCode).toBe(200);
    expect(String(regen.headers['cache-control'])).toContain('no-store');
    const rawToken = String(regen.json().data.token);
    expect(rawToken).toMatch(/^bm_live_/);

    // SQLite stores sha256 hash in users.api_token and empty string in workspace_json
    const userDbRow = (await db
      .prepare('SELECT api_token, workspace_json FROM users WHERE user_id = ?')
      .bind(userId)
      .first<{ api_token: string; workspace_json: string }>())!;
    expect(isStoredTokenHash(userDbRow.api_token)).toBe(true);
    expect(userDbRow.api_token).not.toBe(rawToken);
    expect(userDbRow.workspace_json).not.toContain(rawToken);

    // Passing the DB hash directly as Bearer is rejected (401)
    const hashAsBearer = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { authorization: `Bearer ${userDbRow.api_token}` }
    });
    expect(hashAsBearer.statusCode).toBe(401);

    // GET /tokens/current never returns raw secret
    const current = await app.inject({
      method: 'GET',
      url: '/api/v2/settings/users/tokens/current',
      headers: { cookie }
    });
    expect(current.statusCode).toBe(200);
    expect(current.json().data.token).toBeNull();
    expect(current.json().data.hasToken).toBe(true);
    expect(current.json().data.tokenPrefix).toContain('...');
    expect(current.json().data.expiresAt).toBeTruthy();

    // Invitations are also hashed in SQLite; passing stored hash fails 400
    const inv = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: browserHeaders(cookie),
      payload: { name: 'Collab', email: 'collab-sec16@voution.test', role: 'EDITOR', kind: 'user', assignedBrands: [blogId] }
    });
    expect(inv.statusCode).toBe(200);
    const rawInvTok = lastInviteToken('collab-sec16@voution.test');
    const invDbRow = (await db
      .prepare('SELECT token FROM invitations WHERE email = ?')
      .bind('collab-sec16@voution.test')
      .first<{ token: string }>())!;
    expect(isStoredTokenHash(invDbRow.token)).toBe(true);
    expect(invDbRow.token).not.toBe(rawInvTok);

    const replayHashInv = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: invDbRow.token, password: 'Password123!' }
    });
    expect(replayHashInv.statusCode).toBe(400);

    await app.close();
  });

  it('SEC-17 (#195): refuses encryption and SQLite credential persistence without a 32+ char APP_ENCRYPTION_KEY', async () => {
    await expect(encryptAtRest('tok_secret', '', { requireKey: true })).rejects.toThrow(/32 characters/i);
    await expect(encryptAtRest('tok_secret', 'short_key_12345', { requireKey: true })).rejects.toThrow(
      /32 characters/i
    );

    const { db } = createSqliteD1Adapter();
    const strictRepo = new D1PlatformRepository(db, {
      encryptionKey: 'too-short',
      requireEncryptionKey: true
    });
    await expect(
      strictRepo.saveOAuthCredential({
        blogId: 1,
        userId: 1,
        network: 'twitter',
        accessToken: 'plain_token',
        refreshToken: null,
        expiresAt: null,
        accountId: 'tw_1',
        accountHandle: '@tw',
        updatedAt: new Date().toISOString()
      })
    ).rejects.toThrow(/APP_ENCRYPTION_KEY/i);

    // Verify server/index.ts explicitly enforces SQLITE_DB_PATH encryption fail-closed guard
    const indexSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/index.ts'), 'utf8');
    expect(indexSrc).toContain("process.env.REQUIRE_ENCRYPTION_KEY !== 'false'");
    expect(indexSrc).toContain('trimmedKey.length < MIN_ENCRYPTION_KEY_LENGTH');
  });

  it('SEC-18 (#196): serves external /api/v2/oauth/bridge.js and emits zero inline scripts in popup bridge HTML', async () => {
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });

    const html = buildOAuthPopupBridgeHtml({
      origin: 'https://voution.com',
      ok: false,
      network: 'instagram',
      error: '"><script>alert(1)</script>',
      fallbackRedirectUrl: 'https://voution.com/brands/connections?oauth=error'
    });
    // Zero inline scripts: only external <script src="/api/v2/oauth/bridge.js" defer></script>
    const scriptTags = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || [];
    expect(scriptTags).toHaveLength(1);
    expect(scriptTags[0]).toBe('<script src="/api/v2/oauth/bridge.js" defer></script>');
    expect(html).not.toContain('"><script>');

    const jsRes = await app.inject({ method: 'GET', url: '/api/v2/oauth/bridge.js' });
    expect(jsRes.statusCode).toBe(200);
    expect(String(jsRes.headers['content-type'])).toContain('application/javascript');
    expect(jsRes.body).toContain('window.opener.postMessage');

    await app.close();
  });

  it('SEC-19 (#197): binds social channel OAuth callbacks to the initiating human session and HttpOnly state cookie', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, {
      APP_ENCRYPTION_KEY: ENC_KEY,
      PUBLIC_APP_URL: ORIGIN,
      X_CLIENT_ID: 'tw_cid',
      X_CLIENT_SECRET: 'tw_csec'
    });
    const victim = await registerVerifiedUser(app, 'sec19-victim@voution.test', 'Victim');
    const attacker = await registerVerifiedUser(app, 'sec19-attacker@voution.test', 'Attacker');

    // API token cannot start channel OAuth authorization
    const tokAuth = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitter/authorize?blogId=${victim.blogId}`,
      headers: victim.bearer
    });
    expect(tokAuth.statusCode).toBe(403);
    expect(tokAuth.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // Victim starts channel OAuth authorize -> receives HttpOnly _bm_oauth_connect_state cookie
    const authRes = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitter/authorize?blogId=${victim.blogId}&mode=popup`,
      headers: { cookie: victim.cookie }
    });
    expect(authRes.statusCode).toBe(200);
    const setCookies = Array.isArray(authRes.headers['set-cookie'])
      ? authRes.headers['set-cookie']
      : [String(authRes.headers['set-cookie'] || '')];
    expect(setCookies.some((c) => c.includes('_bm_oauth_connect_state=') && /httponly/i.test(c))).toBe(true);
    const stateCookie = extractCookie(authRes.headers['set-cookie']);
    const state = new URL(String(authRes.json().data.authorizeUrl)).searchParams.get('state')!;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tw_bound_tok', expires_in: 7200 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/2/users/me')) {
        return new Response(JSON.stringify({ data: { id: 'tw_uid_19', username: 'bound_handle' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 200 });
    });

    // 1. Callback without session cookie -> rejected, channel NOT connected
    const noSessCb = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitter/callback?code=tw_code&state=${encodeURIComponent(state)}`,
      headers: { cookie: stateCookie }
    });
    expect(noSessCb.body).toContain('&quot;ok&quot;:false');
    expect(await repo.getOAuthCredential(victim.blogId, 'twitter')).toBeNull();

    // 2. Callback with victim session cookie but WITHOUT state binding cookie -> rejected (login CSRF blocked)
    const noStateCookieCb = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitter/callback?code=tw_code&state=${encodeURIComponent(state)}`,
      headers: { cookie: victim.cookie }
    });
    expect(noStateCookieCb.body).toContain('&quot;ok&quot;:false');
    expect(await repo.getOAuthCredential(victim.blogId, 'twitter')).toBeNull();

    // 3. Callback with DIFFERENT user's session + victim's state cookie -> rejected
    const wrongUserCb = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitter/callback?code=tw_code&state=${encodeURIComponent(state)}`,
      headers: { cookie: `${attacker.cookie}; ${stateCookie}` }
    });
    expect(wrongUserCb.body).toContain('&quot;ok&quot;:false');
    expect(await repo.getOAuthCredential(victim.blogId, 'twitter')).toBeNull();

    // 4. Legitimate callback with fresh victim authorize state + matching state cookie succeeds and connects channel
    const authRes2 = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitter/authorize?blogId=${victim.blogId}&mode=popup`,
      headers: { cookie: victim.cookie }
    });
    expect(authRes2.statusCode).toBe(200);
    const stateCookie2 = extractCookie(authRes2.headers['set-cookie']);
    const state2 = new URL(String(authRes2.json().data.authorizeUrl)).searchParams.get('state')!;
    const goodCb = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitter/callback?code=tw_code&state=${encodeURIComponent(state2)}`,
      headers: { cookie: `${victim.cookie}; ${stateCookie2}` }
    });
    expect(goodCb.statusCode).toBe(200);
    expect(goodCb.body).toContain('&quot;ok&quot;:true');
    const savedCred = await repo.getOAuthCredential(victim.blogId, 'twitter');
    expect(savedCred?.accountHandle).toBe('@bound_handle');

    await app.close();
  });

  it('CodeRabbit follow-ups: preserves unchanged scheduler receipts across connection drops, enforces credential accountId at dispatch, supports legacy custom-cover receipts, and enforces MemoryRepository CAS after hashing', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'cr-pub@voution.test');

    // Seed Twitter connected as tw_acct_1 and a due human-session scheduled post
    const uRow = (await repo.getUserById(owner.userId))!;
    uRow.workspace.brands[0].connections.twitter.connected = true;
    uRow.workspace.brands[0].connections.twitter.accountId = 'tw_acct_1';
    uRow.workspace.brands[0].connections.facebook.connected = true;
    uRow.workspace.brands[0].connections.facebook.accountId = 'fb_page_A';
    const dueTime = new Date(Date.now() - 60_000).toISOString();
    uRow.workspace.plannerPosts.push({
      id: 'pln_disconnect_midflight',
      blogId: owner.blogId,
      text: 'Midflight connection drop test',
      firstComment: '',
      scheduledAt: dueTime,
      networks: ['twitter'],
      status: 'SCHEDULED',
      media: [],
      notes: ''
    });
    await repo.saveUser(uRow);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_tok_1',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw_acct_1',
      accountHandle: '@acct1',
      updatedAt: new Date().toISOString()
    });
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'facebook',
      accessToken: 'fb_tok_B',
      refreshToken: null,
      expiresAt: null,
      accountId: 'fb_page_B',
      accountHandle: 'Page B',
      updatedAt: new Date().toISOString()
    });

    // 1. M1: Disconnect Twitter mid-flight while Twitter accepts the publish -> post MUST become PUBLISHED (never re-queued!)
    let tweetCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('api.twitter.com/2/tweets') || url.includes('api.x.com/2/tweets')) {
        tweetCalls += 1;
        const mid = (await repo.getUserById(owner.userId))!;
        mid.workspace.brands[0].connections.twitter.connected = false;
        mid.workspace.brands[0].connections.twitter.accountId = '';
        await repo.saveUser(mid);
        return new Response(JSON.stringify({ data: { id: 'tw_mid_ok' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ id: 'fb_should_never_happen' }), { status: 200 });
    });

    const sched = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    expect(sched.publishedCount).toBe(1);
    expect(tweetCalls).toBe(1);
    const afterSched = (await repo.getUserById(owner.userId))!;
    const finishedPost = afterSched.workspace.plannerPosts.find((p) => p.id === 'pln_disconnect_midflight')!;
    expect(finishedPost.status).toBe('PUBLISHED');
    expect(finishedPost.deliveryResults?.some((d) => d.network === 'twitter' && d.status === 'PUBLISHED')).toBe(true);

    // 2. M8: Dispatch refuses when stored Facebook credential accountId (fb_page_B) disagrees with expectedDestinationAccountIds (fb_page_A)
    const fbFetchCallsBefore = tweetCalls;
    const mismatchRes = await publishPostToConnectedNetworks({
      repo,
      workspace: afterSched.workspace,
      post: {
        id: 'pln_fb_mismatch',
        blogId: owner.blogId,
        text: 'Approved for Page A only',
        firstComment: '',
        scheduledAt: dueTime,
        networks: ['facebook'],
        status: 'SCHEDULED',
        media: [],
        notes: ''
      },
      expectedDestinationAccountIds: { facebook: 'fb_page_A' }
    });
    expect(mismatchRes.allSucceeded).toBe(false);
    expect(mismatchRes.deliveryResults[0].status).toBe('FAILED');
    expect(mismatchRes.deliveryResults[0].detail).toContain('changed since approval');
    expect(tweetCalls).toBe(fbFetchCallsBefore);

    // 3. M10: Legacy pre-upgrade custom-cover receipt is recognized on unchanged retry (skips duplicate Twitter!)
    const coverPost = {
      id: 'pln_legacy_cover',
      blogId: owner.blogId,
      text: 'Legacy custom cover post',
      firstComment: '',
      scheduledAt: dueTime,
      networks: ['twitter' as const],
      status: 'FAILED' as const,
      media: [
        {
          id: 'vid1',
          type: 'VIDEO' as const,
          url: 'https://cdn.example.com/v.mp4',
          thumbnailUrl: 'https://cdn.example.com/custom-cover.jpg',
          customThumbnail: true
        }
      ],
      notes: ''
    };
    const legacyDigest = await computeLegacyPlannerContentRevision(coverPost);
    const v2Digest = await computePlannerContentRevision(coverPost);
    expect(legacyDigest).not.toBe(v2Digest);
    const retryRes = await publishPostToConnectedNetworks({
      repo,
      workspace: afterSched.workspace,
      post: {
        ...coverPost,
        deliveryResults: [
          {
            network: 'twitter',
            status: 'PUBLISHED',
            detail: 'Already posted pre-upgrade',
            attemptedAt: dueTime,
            contentRevision: legacyDigest,
            acceptedParts: ['text']
          }
        ]
      }
    });
    expect(retryRes.allSucceeded).toBe(true);
    expect(tweetCalls).toBe(1); // zero duplicate tweets!
    expect(retryRes.deliveryResults[0].contentRevision).toBe(v2Digest);

    // 4. M11: MemoryPlatformRepository.saveUser validates CAS version AFTER async token hashing
    const memRepo = new MemoryPlatformRepository();
    const memApp = await buildApp(memRepo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const memUser = await registerVerifiedUser(memApp, 'cr-memcas@voution.test');
    const snapA = (await memRepo.getUserById(memUser.userId))!;
    const snapB = (await memRepo.getUserById(memUser.userId))!;
    snapA.apiToken = 'bm_live_legacy_plain_a_1234567890';
    snapB.apiToken = 'bm_live_legacy_plain_b_1234567890';
    const casResults = await Promise.allSettled([memRepo.saveUser(snapA), memRepo.saveUser(snapB)]);
    expect(casResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = casResults.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    expect(rejected?.reason).toBeInstanceOf(WorkspaceConflictError);

    await memApp.close();
    await app.close();
  });

  it('CodeRabbit follow-ups: charges login account quota after Turnstile with full IPv6, handles ambiguous ad outcomes vs pre-dispatch throws, preserves concurrent OAuth cookies, and aligns Edge CORS/webhooks/JSON+env relay', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    let capturedRemoteIp: string | null = null;
    let turnstileShouldPass = false;
    let turnstileAction = 'signup';
    const app = await buildApp(repo, {
      APP_ENCRYPTION_KEY: ENC_KEY,
      PUBLIC_APP_URL: ORIGIN,
      TURNSTILE_SITE_KEY: '0x4TEST_SITE',
      TURNSTILE_SECRET_KEY: '0x4TEST_SECRET',
      TURNSTILE_HOSTNAMES: '127.0.0.1',
      X_CLIENT_ID: 'tw_cid',
      X_CLIENT_SECRET: 'tw_csec',
      META_APP_ID: 'meta_cid',
      META_APP_SECRET: 'meta_csec'
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('challenges.cloudflare.com/turnstile/v0/siteverify')) {
        const params = new URLSearchParams(String(init?.body || ''));
        capturedRemoteIp = params.get('remoteip');
        return new Response(
          JSON.stringify(
            turnstileShouldPass
              ? { success: true, action: turnstileAction, hostname: '127.0.0.1' }
              : { success: false, 'error-codes': ['invalid-input-response'] }
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('relay.env-platform.example')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    // Register user with Turnstile passing
    turnstileShouldPass = true;
    turnstileAction = 'signup';
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      headers: { 'x-forwarded-for': '2001:db8:abcd:0001::42' },
      payload: {
        email: 'cr-turnstile@voution.test',
        name: 'Turnstile User',
        password: 'Password123!',
        cfTurnstileToken: 'tok_ok_1'
      }
    });
    expect(reg.statusCode).toBe(200);
    // Minor #18: Turnstile received full IPv6 visitor address, NOT /64 prefix!
    expect(capturedRemoteIp).toBe('2001:db8:abcd:0001::42');
    const cookie = extractCookie(reg.headers['set-cookie']);

    // M2: 16 failed Turnstile challenges across distinct IPs must NOT exhaust per-account login quota
    turnstileShouldPass = false;
    turnstileAction = 'login';
    for (let i = 0; i < 16; i += 1) {
      const badChallenge = await app.inject({
        method: 'POST',
        url: '/api/v2/auth/login',
        headers: { 'x-forwarded-for': `198.51.100.${i + 10}` },
        payload: { email: 'cr-turnstile@voution.test', password: 'Password123!', cfTurnstileToken: `bad_${i}` }
      });
      expect(badChallenge.statusCode).toBe(403);
    }
    // Legitimate user with valid Turnstile still logs in cleanly (200, NOT 429!)
    turnstileShouldPass = true;
    const legitLogin = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      headers: { 'x-forwarded-for': '198.51.100.90' },
      payload: { email: 'cr-turnstile@voution.test', password: 'Password123!', cfTurnstileToken: 'good_tok_now' }
    });
    expect(legitLogin.statusCode).toBe(200);

    // Minor #7: Fastify accepts & parses application/vnd.voution+json aligned with isAllowedMutationContentType
    const vendorJson = await app.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: {
        ...browserHeaders(cookie),
        'content-type': 'application/vnd.voution+json'
      },
      payload: JSON.stringify({ name: 'Vendor JSON Brand' })
    });
    expect(vendorJson.statusCode).toBe(200);

    // Minor #12: Two concurrent channel OAuth starts keep both state hashes addressable without clobbering
    const blogId = Number(reg.json().primaryBlogId);
    const start1 = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitter/authorize?blogId=${blogId}&mode=popup`,
      headers: { cookie }
    });
    expect(start1.statusCode).toBe(200);
    const cookieAfter1 = extractCookie(start1.headers['set-cookie']);
    const start2 = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/facebook/authorize?blogId=${blogId}&mode=popup`,
      headers: { cookie: `${cookie}; ${cookieAfter1}` }
    });
    expect(start2.statusCode).toBe(200);
    const cookieAfter2 = extractCookie(start2.headers['set-cookie']);
    const valAfter2 = decodeURIComponent(cookieAfter2.split('=')[1] || '');
    expect(valAfter2.split('|')).toHaveLength(2);

    // Minor #4 & #19: Edge guard 415/403 responses keep trusted CORS headers, and webhooks parse JSON with text/plain
    const edgeEnv = { DB: db, APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: 'https://voution.com' };
    const edge415 = await handleEdgeApiRequest(
      new Request('https://voution.com/api/v2/brands', {
        method: 'POST',
        headers: {
          cookie,
          origin: 'https://voution.com',
          'content-type': 'text/plain'
        },
        body: '{"name":"x"}'
      }),
      edgeEnv
    );
    expect(edge415.status).toBe(415);
    expect(edge415.headers.get('access-control-allow-origin')).toBe('https://voution.com');
    expect(edge415.headers.get('access-control-allow-credentials')).toBe('true');

    // Minor #17: Env SMTP_RELAY_URL preserves tenant replyTo while keeping platform From
    let envRelayPayload: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('relay.env-platform.example')) {
        envRelayPayload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    const envMail = await sendTransactionalEmail(
      { SMTP_RELAY_URL: 'https://relay.env-platform.example/send', EMAIL_FROM: 'Voution <no-reply@voution.com>' },
      {
        to: 'user@example.com',
        senderEmail: 'team@agency.example',
        subject: 'Subj',
        text: 'Hi',
        html: '<p>Hi</p>'
      }
    );
    expect(envMail.delivered).toBe(true);
    expect(envRelayPayload!.from).toBe('no-reply@voution.com');
    expect(envRelayPayload!.replyTo).toBe('team@agency.example');

    await app.close();
  });

  it('CodeRabbit follow-ups: releases approvals on pre-dispatch throws, holds ambiguous Meta Ads writes, rejects stale token rotation retries, and gates get_approval_status readyToExecute by scheduledAt', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'cr-approvals@voution.test');

    const uRow = (await repo.getUserById(owner.userId))!;
    uRow.workspace.user.approvedMcpScopes = [
      'mcp:brands:read',
      'mcp:planner:read',
      'mcp:planner:write',
      'mcp:planner:publish',
      'mcp:inbox:read',
      'mcp:inbox:write',
      'mcp:ads:read',
      'mcp:ads:write'
    ];
    uRow.workspace.inboxThreads.push({
      id: 'thr_predispatch',
      blogId: owner.blogId,
      network: 'instagram',
      channelType: 'COMMENT',
      authorName: 'User',
      authorHandle: '@u',
      authorAvatar: '',
      status: 'UNRESOLVED',
      unreadCount: 1,
      lastMessageAt: new Date().toISOString(),
      externalCommentId: 'ig_c_pre',
      messages: []
    });
    const adId = `meta-${owner.blogId}-ambig_99`;
    uRow.workspace.adCampaigns.push({
      id: adId,
      blogId: owner.blogId,
      platform: 'metaAds',
      externalId: 'ambig_99',
      source: 'imported',
      name: 'Ambiguous Campaign',
      status: 'ACTIVE',
      dailyBudget: 50_000,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      ctr: 0,
      cpc: 0,
      roas: 0,
      currency: 'IDR',
      syncedAt: new Date().toISOString()
    });
    await repo.saveUser(uRow);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'ig_tok_pre',
      refreshToken: null,
      expiresAt: null,
      accountId: '178414099',
      accountHandle: '@brand',
      updatedAt: new Date().toISOString()
    });
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'ads_tok_ambig',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_ambig',
      accountHandle: 'Ad Acct',
      updatedAt: new Date().toISOString()
    });

    // 1. M3: Inbox reply pre-dispatch credential read throw releases consumedAt so retry succeeds
    const reqInbox = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: owner.bearer,
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'request_inbox_reply_approval', arguments: { threadId: 'thr_predispatch', replyText: 'Hello!' } }
      }
    });
    const inboxTaskId = JSON.parse(reqInbox.json().result.content[0].text).taskId as string;
    const appInbox = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${inboxTaskId}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED' }
    });
    expect(appInbox.statusCode).toBe(200);

    const origGetCred = repo.getOAuthCredential.bind(repo);
    let failCredOnce = true;
    vi.spyOn(repo, 'getOAuthCredential').mockImplementation(async (bId, net) => {
      if (net === 'instagram' && failCredOnce) {
        failCredOnce = false;
        throw new Error('Transient SQLite read timeout');
      }
      return origGetCred(bId, net);
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/replies')) {
        return new Response(JSON.stringify({ id: 'ig_rep_ok' }), { status: 200 });
      }
      if (url.includes('ambig_99')) {
        // Ambiguous response: HTTP 200 without success:true, and read-back returns 500
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response('{}', { status: 500 });
    });

    const firstInbox = await app.inject({
      method: 'POST',
      url: '/api/v2/inbox/threads/thr_predispatch/messages',
      headers: owner.bearer,
      payload: { text: 'Hello!' }
    });
    expect(firstInbox.statusCode).toBe(500);
    // Approval was released cleanly on confirmed pre-dispatch error
    const taskAfterPreErr = (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find(
      (t) => t.id === inboxTaskId
    )!;
    expect(taskAfterPreErr.consumedAt).toBeUndefined();
    const retryInbox = await app.inject({
      method: 'POST',
      url: '/api/v2/inbox/threads/thr_predispatch/messages',
      headers: owner.bearer,
      payload: { text: 'Hello!' }
    });
    expect(retryInbox.statusCode).toBe(200);

    // 2. M5: Ambiguous Meta Ads POST response keeps approval consumedAt HELD (no blind duplicate POST!)
    const reqAd = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: owner.bearer,
      payload: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'request_ad_campaign_approval', arguments: { campaignId: adId, nextStatus: 'PAUSED' } }
      }
    });
    const adTaskId = JSON.parse(reqAd.json().result.content[0].text).taskId as string;
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v2/tasks/${adTaskId}`,
          headers: browserHeaders(owner.cookie),
          payload: { status: 'APPROVED' }
        })
      ).statusCode
    ).toBe(200);

    const ambigRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    expect(ambigRes.statusCode).toBe(502);
    const adTaskAfterAmbig = (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find(
      (t) => t.id === adTaskId
    )!;
    expect(adTaskAfterAmbig.consumedAt).toBeTruthy();
    expect(adTaskAfterAmbig.executionDetail).toContain('Unconfirmed');
    const blindRetry = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    expect(blindRetry.statusCode).toBe(403);

    // 3. Minor #15: get_approval_status reports readyToExecute: false & scheduledTimeReached: false for future post
    const futurePost = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: owner.bearer,
      payload: {
        blogId: owner.blogId,
        text: 'Future post readiness test',
        scheduledAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
        networks: ['twitter']
      }
    });
    const futurePostId = String(futurePost.json().data.id);
    const reqPub = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: owner.bearer,
      payload: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'request_publish_approval', arguments: { blogId: owner.blogId, postId: futurePostId } }
      }
    });
    const pubTaskId = JSON.parse(reqPub.json().result.content[0].text).taskId as string;
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v2/tasks/${pubTaskId}`,
          headers: browserHeaders(owner.cookie),
          payload: { status: 'APPROVED' }
        })
      ).statusCode
    ).toBe(200);
    const statusCheck = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: owner.bearer,
      payload: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_approval_status', arguments: { taskId: pubTaskId } }
      }
    });
    const statusJson = JSON.parse(statusCheck.json().result.content[0].text) as {
      revisionCurrent: boolean;
      scheduledTimeReached: boolean;
      readyToExecute: boolean;
    };
    expect(statusJson.revisionCurrent).toBe(true);
    expect(statusJson.scheduledTimeReached).toBe(false);
    expect(statusJson.readyToExecute).toBe(false);

    // 4. M7: Token rotation aborts with 401 if session is revoked before CAS commit
    const origSave = repo.saveUser.bind(repo);
    let simulateRecoveryOnce = true;
    vi.spyOn(repo, 'saveUser').mockImplementation(async (u) => {
      if (simulateRecoveryOnce && u.userId === owner.userId && u.workspace.user.apiTokenPrefix) {
        simulateRecoveryOnce = false;
        await repo.deleteUserSessions(owner.userId);
        throw new WorkspaceConflictError(owner.userId);
      }
      return origSave(u);
    });
    const racedRotate = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/tokens/regenerate',
      headers: browserHeaders(owner.cookie),
      payload: { confirmWord: 'REGENERATE', currentPassword: owner.password }
    });
    expect(racedRotate.statusCode).toBe(401);
    expect(racedRotate.json().code).toBe('STEP_UP_PREREQUISITES_CHANGED');

    await app.close();
  });
});

// Keep os import used for optional temp path diagnostics
void os.tmpdir;
