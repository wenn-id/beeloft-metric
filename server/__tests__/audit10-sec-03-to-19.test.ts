import { mockPublicHttps } from './mockPublicHttps.js';
import crypto from 'node:crypto';
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { handleEdgeApiRequest } from '../cloudflare/edgeRouter.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import {
  encryptAtRest,
  generateCurrentTotpCode,
  isNonAuthenticableApiToken,
  isStoredTokenHash,
  resolveSqliteEncryptionStartup,
  sha256Hex
} from '../security/crypto.js';
import { isTrustedProxyAddress } from '../security/authGuard.js';
import { sendTransactionalEmail } from '../services/mailer.js';
import { buildOAuthPopupBridgeHtml } from '../services/oauthFlow.js';
import { recordPendingNoWriteApprovalRelease } from '../services/sync/remoteAdCampaigns.js';
import {
  computeLegacyPlannerContentRevision,
  computePlannerContentRevision,
  computePlannerPostRevision,
  postToRevisionInput
} from '../services/plannerRevision.js';
import { publishPostToConnectedNetworks } from '../services/socialPublish.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import { SavePreconditionError, WorkspaceConflictError } from '../types.js';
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

    // Exercise the actual SQLite startup encryption guard behaviorally (short key, valid key, and local opt-out)
    expect(() => resolveSqliteEncryptionStartup('', undefined)).toThrow(/minimum 32 characters/i);
    expect(() => resolveSqliteEncryptionStartup('short_key_12345', 'true')).toThrow(/minimum 32 characters/i);

    const validStartup = resolveSqliteEncryptionStartup(ENC_KEY, undefined);
    expect(validStartup.requireEncryptionKey).toBe(true);
    expect(validStartup.encryptionKey).toBe(ENC_KEY);
    expect(validStartup.warning).toBeUndefined();

    const optOutEmpty = resolveSqliteEncryptionStartup('', 'false');
    expect(optOutEmpty.requireEncryptionKey).toBe(false);
    expect(optOutEmpty.encryptionKey).toBeUndefined();
    expect(optOutEmpty.warning).toContain('will NOT be encrypted');

    const optOutShort = resolveSqliteEncryptionStartup('dev-short-key', 'false');
    expect(optOutShort.requireEncryptionKey).toBe(false);
    expect(optOutShort.encryptionKey).toBe('dev-short-key');
    expect(optOutShort.warning).toContain('weak key');
    expect(optOutShort.warning).not.toContain('will NOT be encrypted');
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
    expect(
      setCookies.some((c) => /_bm_oauth_connect_state_[a-f0-9]{12}=/i.test(c) && /httponly/i.test(c))
    ).toBe(true);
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
    let fbCalls = 0;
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
      if (url.includes('graph.facebook.com')) {
        fbCalls += 1;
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
    const fbCallsBefore = fbCalls;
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
    expect(fbCalls).toBe(fbCallsBefore);
    expect(fbCalls).toBe(0);

    // 3. M10 + R4-M12: Legacy pre-upgrade custom-cover receipt requires immutable checkpoint cover
    // evidence (`trustedLegacyCoverNetworks`) before upgrading; unverified embedded receipt MUST NOT skip.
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
    // With verified checkpoint cover evidence -> upgrades receipt and skips duplicate Twitter dispatch.
    const verifiedRetryRes = await publishPostToConnectedNetworks({
      repo,
      workspace: afterSched.workspace,
      trustedLegacyCoverNetworks: new Set(['twitter']),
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
    expect(verifiedRetryRes.allSucceeded).toBe(true);
    expect(tweetCalls).toBe(1); // zero duplicate tweets when cover checkpoint verified!
    expect(verifiedRetryRes.deliveryResults[0].contentRevision).toBe(v2Digest);

    // Without verified checkpoint cover evidence -> MUST NOT falsely upgrade or skip dispatch
    // (attempts live dispatch and fails because Twitter was disconnected above, never returning PUBLISHED).
    const unverifiedRetryRes = await publishPostToConnectedNetworks({
      repo,
      workspace: afterSched.workspace,
      post: {
        ...coverPost,
        deliveryResults: [
          {
            network: 'twitter',
            status: 'PUBLISHED',
            detail: 'Unverified legacy cover receipt',
            attemptedAt: dueTime,
            contentRevision: legacyDigest,
            acceptedParts: ['text']
          }
        ]
      }
    });
    expect(unverifiedRetryRes.allSucceeded).toBe(false);
    expect(unverifiedRetryRes.deliveryResults[0].status).not.toBe('PUBLISHED');
    expect(
      unverifiedRetryRes.deliveryResults.some(
        (d) => d.status === 'PUBLISHED' && d.contentRevision === v2Digest
      )
    ).toBe(false);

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

    // Minor #6 & #16: Both sequential and truly overlapping channel OAuth starts use attempt-specific
    // cookies so neither start nor callback overwrites or clears another in-flight attempt.
    const blogId = Number(reg.json().primaryBlogId);
    // Control: sequential starts produce distinct attempt cookies
    const seq1 = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitter/authorize?blogId=${blogId}&mode=popup`,
      headers: { cookie }
    });
    expect(seq1.statusCode).toBe(200);
    const seqCookie1 = extractCookie(seq1.headers['set-cookie']);
    const seq2 = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/facebook/authorize?blogId=${blogId}&mode=popup`,
      headers: { cookie: `${cookie}; ${seqCookie1}` }
    });
    expect(seq2.statusCode).toBe(200);
    const seqCookie2 = extractCookie(seq2.headers['set-cookie']);
    expect(seqCookie1.split('=')[0]).not.toBe(seqCookie2.split('=')[0]);

    // Overlapping starts: both requests start with the exact SAME initial cookie header
    const [ov1, ov2] = await Promise.all([
      app.inject({
        method: 'GET',
        url: `/api/v2/oauth/twitter/authorize?blogId=${blogId}&mode=popup`,
        headers: { cookie }
      }),
      app.inject({
        method: 'GET',
        url: `/api/v2/oauth/facebook/authorize?blogId=${blogId}&mode=popup`,
        headers: { cookie }
      })
    ]);
    expect(ov1.statusCode).toBe(200);
    expect(ov2.statusCode).toBe(200);
    const ovCookie1 = extractCookie(ov1.headers['set-cookie']);
    const ovCookie2 = extractCookie(ov2.headers['set-cookie']);
    expect(ovCookie1.split('=')[0]).not.toBe(ovCookie2.split('=')[0]);
    const ovStateTw = new URL(String(ov1.json().data.authorizeUrl)).searchParams.get('state')!;
    const ovStateFb = new URL(String(ov2.json().data.authorizeUrl)).searchParams.get('state')!;
    const sharedJar = `${cookie}; ${ovCookie1}; ${ovCookie2}`;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tw_ov_tok', expires_in: 7200 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/2/users/me')) {
        return new Response(JSON.stringify({ data: { id: 'tw_ov_uid', username: 'ov_tw_handle' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('graph.facebook.com') && url.includes('/oauth/access_token')) {
        return new Response(JSON.stringify({ access_token: 'fb_ov_tok', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('graph.facebook.com') && url.includes('/me/accounts')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'fb_ov_page', name: 'Overlap Page', access_token: 'fb_ov_page_tok' }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200 });
    });

    const ovCbTw = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitter/callback?code=tw_code&state=${encodeURIComponent(ovStateTw)}`,
      headers: { cookie: sharedJar }
    });
    expect(ovCbTw.statusCode).toBe(200);
    expect(ovCbTw.body).toContain('&quot;ok&quot;:true');
    // Assert Twitter's callback expires ONLY Twitter's attempt cookie, apply that response to the
    // cookie jar, and pass the updated jar to Facebook's callback.
    const twAttemptCookieName = ovCookie1.split('=')[0];
    const fbAttemptCookieName = ovCookie2.split('=')[0];
    const twSetCookies = Array.isArray(ovCbTw.headers['set-cookie'])
      ? ovCbTw.headers['set-cookie']
      : ovCbTw.headers['set-cookie']
        ? [String(ovCbTw.headers['set-cookie'])]
        : [];
    expect(
      twSetCookies.some(
        (c) => c.startsWith(`${twAttemptCookieName}=`) && (/max-age=0/i.test(c) || /expires=thu, 01 jan 1970/i.test(c))
      )
    ).toBe(true);
    expect(twSetCookies.some((c) => c.startsWith(`${fbAttemptCookieName}=`))).toBe(false);
    const jarMap = new Map<string, string>();
    for (const part of sharedJar.split(';')) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf('=');
      if (eq > 0) jarMap.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
    }
    for (const sc of twSetCookies) {
      const pair = sc.split(';')[0].trim();
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq);
      const val = pair.slice(eq + 1);
      if (/max-age=0/i.test(sc) || /expires=thu, 01 jan 1970/i.test(sc) || !val) {
        jarMap.delete(name);
      } else {
        jarMap.set(name, val);
      }
    }
    expect(jarMap.has(twAttemptCookieName)).toBe(false);
    expect(jarMap.has(fbAttemptCookieName)).toBe(true);
    const jarAfterTw = Array.from(jarMap.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    const ovCbFb = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/facebook/callback?code=fb_code&state=${encodeURIComponent(ovStateFb)}`,
      headers: { cookie: jarAfterTw }
    });
    expect(ovCbFb.statusCode).toBe(200);
    expect(ovCbFb.body).toContain('&quot;ok&quot;:true');
    expect((await repo.getOAuthCredential(blogId, 'twitter'))?.accountId).toBe('tw_ov_uid');
    expect((await repo.getOAuthCredential(blogId, 'facebook'))?.accountId).toBe('fb_ov_page');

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
    mockPublicHttps();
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
    vi.spyOn(repo, 'saveUser').mockImplementation(async (u, opts) => {
      if (simulateRecoveryOnce && u.userId === owner.userId && u.workspace.user.apiTokenPrefix) {
        simulateRecoveryOnce = false;
        await repo.deleteUserSessions(owner.userId);
        throw new WorkspaceConflictError(owner.userId);
      }
      return origSave(u, opts);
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

  it('CodeRabbit round-2 follow-ups: atomic reset consumption, atomic session-bound save, unpinned destination hold, legacy cover trash restore, unified JSON/Edge guards, relay test stale-guard, inbox no-dispatch release, override readiness, and bodyless 502 ad hold', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'cr-r2@voution.test');

    // 1. R2-M1: Concurrent password resets using the exact same token allow only ONE winner
    const rawResetTok = 'r2_race_reset_tok_001';
    const resetTokHash = await sha256Hex(rawResetTok);
    await repo.createPasswordReset({
      tokenHash: resetTokHash,
      userId: owner.userId,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      used: false,
      createdAt: new Date().toISOString()
    });
    const [resetA, resetB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v2/auth/reset-password',
        payload: { token: rawResetTok, newPassword: 'WinnerPasswordA1!' }
      }),
      app.inject({
        method: 'POST',
        url: '/api/v2/auth/reset-password',
        payload: { token: rawResetTok, newPassword: 'WinnerPasswordB2!' }
      })
    ]);
    const resetStatuses = [resetA.statusCode, resetB.statusCode].sort();
    expect(resetStatuses).toEqual([200, 400]);

    // Re-login with whichever password won
    const winningPwd = resetA.statusCode === 200 ? 'WinnerPasswordA1!' : 'WinnerPasswordB2!';
    const relogin = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      payload: { email: owner.email, password: winningPwd }
    });
    expect(relogin.statusCode).toBe(200);
    const freshCookie = extractCookie(relogin.headers['set-cookie']);

    // 2. R2-M8: saveUser precondition rejects when active session hash was deleted (both D1 and Memory)
    const rawSessionId = decodeURIComponent(freshCookie.split('=')[1] || '');
    const sessionHash = await sha256Hex(rawSessionId);
    const memRepo = new MemoryPlatformRepository();
    const memApp = await buildApp(memRepo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const memUser = await registerVerifiedUser(memApp, 'cr-r2-mem@voution.test');
    const memSessId = decodeURIComponent(memUser.cookie.split('=')[1] || '');
    const memSessHash = await sha256Hex(memSessId);
    await memRepo.deleteUserSessions(memUser.userId);
    const memSnap = (await memRepo.getUserById(memUser.userId))!;
    await expect(
      memRepo.saveUser(memSnap, { requireActiveSessionHash: memSessHash })
    ).rejects.toBeInstanceOf(SavePreconditionError);
    await memApp.close();

    // 3. R2-M4: requirePinnedDestinationAccounts holds a destination whose expected account ID is empty
    const uRow = (await repo.getUserById(owner.userId))!;
    uRow.workspace.brands[0].connections.twitter.connected = true;
    uRow.workspace.brands[0].connections.twitter.accountId = 'tw_live_99';
    uRow.workspace.user.brandLimit = 10;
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
    await repo.saveUser(uRow);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_tok_99',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw_live_99',
      accountHandle: '@live99',
      updatedAt: new Date().toISOString()
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 'should_not_post' } }), { status: 201 })
    );
    const unpinnedRes = await publishPostToConnectedNetworks({
      repo,
      workspace: (await repo.getUserById(owner.userId))!.workspace,
      post: {
        id: 'pln_unpinned_r2',
        blogId: owner.blogId,
        text: 'Must not publish without pinned accountId',
        firstComment: '',
        scheduledAt: new Date(Date.now() - 60_000).toISOString(),
        networks: ['twitter'],
        status: 'SCHEDULED',
        media: [],
        notes: ''
      },
      expectedDestinationAccountIds: { twitter: '' },
      requirePinnedDestinationAccounts: true
    });
    expect(unpinnedRes.allSucceeded).toBe(false);
    expect(unpinnedRes.deliveryResults[0].status).toBe('FAILED');
    expect(unpinnedRes.deliveryResults[0].detail).toContain('was not pinned when approved');
    expect(fetchSpy).not.toHaveBeenCalled();

    // 4. R2-M10b: Trash restore recovers unchanged legacy custom-cover receipt from ${id}-rev-* and restamps it
    const dueIso = new Date(Date.now() - 60_000).toISOString();
    const trashedCoverPost = {
      id: 'pln_trash_legacy_cover',
      blogId: owner.blogId,
      text: 'Trashed post with custom cover',
      firstComment: '',
      scheduledAt: dueIso,
      networks: ['twitter' as const],
      status: 'FAILED' as const,
      media: [
        {
          id: 'vid_tr_1',
          type: 'VIDEO' as const,
          url: 'https://cdn.example.com/clip.mp4',
          thumbnailUrl: 'https://cdn.example.com/cover.jpg',
          customThumbnail: true
        }
      ],
      notes: ''
    };
    const legacyTrashDigest = await computeLegacyPlannerContentRevision(trashedCoverPost);
    const currentTrashDigest = await computePlannerContentRevision(trashedCoverPost);
    const uTrash = (await repo.getUserById(owner.userId))!;
    uTrash.workspace.deletedPosts = [
      {
        ...trashedCoverPost,
        deletedAt: new Date().toISOString()
      }
    ];
    uTrash.workspace.plannerPosts.push({
      ...trashedCoverPost,
      id: `${trashedCoverPost.id}-rev-old12345`,
      status: 'DRAFT',
      receiptCheckpoint: true,
      deliveryResults: [
        {
          network: 'twitter',
          status: 'PUBLISHED',
          detail: 'Published before upgrade',
          attemptedAt: dueIso,
          contentRevision: legacyTrashDigest,
          acceptedParts: ['text']
        }
      ]
    });
    // Also seed a trashed post carrying ONLY an embedded legacy receipt (no dispatch checkpoint)
    // whose custom cover could have been changed pre-upgrade -> must restore as DRAFT, NOT PUBLISHED.
    const unverifiedCoverPost = {
      ...trashedCoverPost,
      id: 'pln_trash_unverified_cover',
      deliveryResults: [
        {
          network: 'twitter' as const,
          status: 'PUBLISHED' as const,
          detail: 'Legacy embedded receipt before cover edit',
          attemptedAt: dueIso,
          contentRevision: legacyTrashDigest,
          acceptedParts: ['text']
        }
      ]
    };
    uTrash.workspace.deletedPosts.push({
      ...unverifiedCoverPost,
      deletedAt: new Date().toISOString()
    });
    await repo.saveUser(uTrash);
    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/v2/planner/deleted/${trashedCoverPost.id}/restore`,
      headers: browserHeaders(freshCookie)
    });
    expect(restoreRes.statusCode).toBe(200);
    const restoredPost = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find(
      (p) => p.id === trashedCoverPost.id
    )!;
    expect(restoredPost.status).toBe('PUBLISHED');
    expect(restoredPost.deliveryResults?.some((d) => d.network === 'twitter' && d.contentRevision === currentTrashDigest)).toBe(
      true
    );
    const unverifiedRestoreRes = await app.inject({
      method: 'POST',
      url: `/api/v2/planner/deleted/${unverifiedCoverPost.id}/restore`,
      headers: browserHeaders(freshCookie)
    });
    expect(unverifiedRestoreRes.statusCode).toBe(200);
    const restoredUnverified = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find(
      (p) => p.id === unverifiedCoverPost.id
    )!;
    expect(restoredUnverified.status).toBe('DRAFT');
    expect(restoredUnverified.deliveryResults?.some((d) => d.contentRevision === currentTrashDigest)).toBe(false);

    // 5. Minor #2, #3, #4: Underscore +json with params works on Fastify; Edge blocks bodyless text/plain and parses param-spoofed JSON
    const underscoreJson = await app.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: {
        ...browserHeaders(freshCookie),
        'content-type': 'application/vnd.example_v1+json; charset=utf-8'
      },
      payload: JSON.stringify({ name: 'Underscore Vendor Brand' })
    });
    expect(underscoreJson.statusCode).toBe(200);

    const edgeEnv = { DB: db, APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: 'https://voution.com' };
    const edgeBodylessTextPlain = await handleEdgeApiRequest(
      new Request('https://voution.com/api/v2/brands', {
        method: 'POST',
        headers: {
          cookie: freshCookie,
          origin: 'https://voution.com',
          'content-type': 'text/plain'
        }
      }),
      edgeEnv
    );
    expect(edgeBodylessTextPlain.status).toBe(415);

    const edgeParamSpoofJson = await handleEdgeApiRequest(
      new Request('https://voution.com/api/v2/brands', {
        method: 'POST',
        headers: {
          cookie: freshCookie,
          origin: 'https://voution.com',
          'content-type': 'application/json; example="application/x-www-form-urlencoded"'
        },
        body: JSON.stringify({ name: 'Param JSON Brand' })
      }),
      edgeEnv
    );
    expect(edgeParamSpoofJson.status).toBe(200);

    // 6. Minor #8: test-mail skips saving lastTestStatus if relay changed mid-test; PUT clears lastTestStatus on relay change
    mockPublicHttps();
    const smtpPut1 = await app.inject({
      method: 'PUT',
      url: `/api/v2/agency-CK/${owner.userId}/smtp-configuration`,
      headers: browserHeaders(freshCookie),
      payload: {
        smtpHost: 'https://relay-a.example.com/send',
        senderEmail: 'a@example.com'
      }
    });
    expect(smtpPut1.statusCode).toBe(200);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('relay-a.example.com')) {
        // User saves relay B while relay A test is in flight
        await app.inject({
          method: 'PUT',
          url: `/api/v2/agency-CK/${owner.userId}/smtp-configuration`,
          headers: browserHeaders(freshCookie),
          payload: {
            smtpHost: 'https://relay-b.example.com/send',
            senderEmail: 'b@example.com'
          }
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    const testMailRes = await app.inject({
      method: 'POST',
      url: `/api/v2/agency-CK/${owner.userId}/test-mail`,
      headers: browserHeaders(freshCookie),
      payload: {}
    });
    expect(testMailRes.statusCode).toBe(200);
    expect(testMailRes.json().data.settingsChangedDuringTest).toBe(true);
    const agencyAfterTest = (await repo.getUserById(owner.userId))!.workspace.agencySettings;
    expect(agencyAfterTest.smtpHost).toBe('https://relay-b.example.com/send');
    expect(agencyAfterTest.lastTestStatus || '').toBe('');

    // 7. Minor #17: Inbox reply with missing write credential releases consumedAt so approval can retry after reconnect
    const uInb = (await repo.getUserById(owner.userId))!;
    uInb.workspace.inboxThreads.push({
      id: 'thr_nodisp_r2',
      blogId: owner.blogId,
      network: 'instagram',
      channelType: 'COMMENT',
      authorName: 'Commenter',
      authorHandle: '@commenter',
      authorAvatar: '',
      status: 'UNRESOLVED',
      unreadCount: 1,
      lastMessageAt: new Date().toISOString(),
      externalCommentId: 'ig_c_nodisp',
      messages: []
    });
    await repo.saveUser(uInb);
    const freshRegen = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/tokens/regenerate',
      headers: browserHeaders(freshCookie),
      payload: { confirmWord: 'REGENERATE', currentPassword: winningPwd }
    });
    expect(freshRegen.statusCode).toBe(200);
    const freshToken = String(freshRegen.json().data.token);
    const freshBearer = { authorization: `Bearer ${freshToken}` };
    const reqInb = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: freshBearer,
      payload: {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'request_inbox_reply_approval',
          arguments: { threadId: 'thr_nodisp_r2', replyText: 'Retryable reply after reconnect' }
        }
      }
    });
    const inbTaskId = JSON.parse(reqInb.json().result.content[0].text).taskId as string;
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v2/tasks/${inbTaskId}`,
          headers: browserHeaders(freshCookie),
          payload: { status: 'APPROVED' }
        })
      ).statusCode
    ).toBe(200);
    const execInb = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: freshBearer,
      payload: {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'execute_approved_action', arguments: { taskId: inbTaskId } }
      }
    });
    expect(execInb.statusCode).toBe(200);
    const execInbBody = execInb.json();
    expect(execInbBody.result?.isError).toBe(false);
    const execInbPayload = JSON.parse(String(execInbBody.result.content[0].text)) as {
      consumedAt: string | null;
      delivery: { status: string; noDispatch?: boolean };
    };
    expect(execInbPayload.consumedAt).toBeNull();
    expect(execInbPayload.delivery.status).toBe('FAILED');
    expect(execInbPayload.delivery.noDispatch).toBe(true);
    const inbTaskAfter = (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find(
      (t) => t.id === inbTaskId
    )!;
    expect(inbTaskAfter.consumedAt).toBeUndefined();
    expect(inbTaskAfter.executionDetail).toContain('Released (not dispatched)');

    // 8. Minor #20: get_approval_status flags legacy task missing networkOverrides snapshot as not revisionCurrent
    const ovPostRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: freshBearer,
      payload: {
        blogId: owner.blogId,
        text: 'Override readiness test',
        scheduledAt: new Date(Date.now() - 60_000).toISOString(),
        networks: ['twitter'],
        networkOverrides: { twitter: { text: 'Custom tweet text' } }
      }
    });
    const ovPostId = String(ovPostRes.json().data.id);
    const reqOv = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: freshBearer,
      payload: {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'request_publish_approval', arguments: { blogId: owner.blogId, postId: ovPostId } }
      }
    });
    const ovTaskId = JSON.parse(reqOv.json().result.content[0].text).taskId as string;
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v2/tasks/${ovTaskId}`,
          headers: browserHeaders(freshCookie),
          payload: { status: 'APPROVED' }
        })
      ).statusCode
    ).toBe(200);
    // Strip networkOverrides from snapshot to simulate pre-upgrade legacy approval task
    const uLeg = (await repo.getUserById(owner.userId))!;
    const legTask = uLeg.workspace.reviewTasks.find((t) => t.id === ovTaskId)!;
    delete legTask.networkOverrides;
    await repo.saveUser(uLeg);
    const legStatus = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: freshBearer,
      payload: {
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: { name: 'get_approval_status', arguments: { taskId: ovTaskId } }
      }
    });
    const legJson = JSON.parse(legStatus.json().result.content[0].text) as {
      revisionCurrent: boolean;
      readyToExecute: boolean;
    };
    expect(legJson.revisionCurrent).toBe(false);
    expect(legJson.readyToExecute).toBe(false);

    // 9. Minor #22: Bodyless 502 from Meta Ads keeps approval consumed (confirmedNoWrite: false)
    const adId = `meta-${owner.blogId}-bodyless502`;
    const uAd = (await repo.getUserById(owner.userId))!;
    uAd.workspace.adCampaigns.push({
      id: adId,
      blogId: owner.blogId,
      platform: 'metaAds',
      externalId: 'bodyless502',
      source: 'imported',
      name: 'Bodyless 502 Campaign',
      status: 'ACTIVE',
      dailyBudget: 50_000,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      cpc: 0,
      ctr: 0,
      roas: 0,
      currency: 'IDR',
      syncedAt: new Date().toISOString()
    });
    await repo.saveUser(uAd);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'meta_tok_502',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_502',
      accountHandle: 'AdAcct',
      updatedAt: new Date().toISOString()
    });
    const reqAd = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: freshBearer,
      payload: {
        jsonrpc: '2.0',
        id: 14,
        method: 'tools/call',
        params: {
          name: 'request_ad_campaign_approval',
          arguments: { campaignId: adId, nextStatus: 'PAUSED' }
        }
      }
    });
    const adTaskId = JSON.parse(reqAd.json().result.content[0].text).taskId as string;
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v2/tasks/${adTaskId}`,
          headers: browserHeaders(freshCookie),
          payload: { status: 'APPROVED' }
        })
      ).statusCode
    ).toBe(200);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 502 }));
    const bodylessRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: freshBearer,
      payload: { status: 'PAUSED' }
    });
    expect(bodylessRes.statusCode).toBe(502);
    const adTaskAfter502 = (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find(
      (t) => t.id === adTaskId
    )!;
    expect(adTaskAfter502.consumedAt).toBeTruthy();

    // Verify D1 saveUser precondition check directly after deleting user sessions
    await repo.deleteUserSessions(owner.userId);
    const d1Snap = (await repo.getUserById(owner.userId))!;
    await expect(
      repo.saveUser(d1Snap, { requireActiveSessionHash: sessionHash })
    ).rejects.toBeInstanceOf(SavePreconditionError);

    await app.close();
  });

  it('CodeRabbit round-3 follow-ups: keeps TOTP on email-change social login, blocks cross-account archived receipt reuse, recovers confirmed no-write ad release failure, preserves OAuth refresh across key rotation, rolls back failed local-file reset flush, validates empty-DB rotation key, and matches Edge trailing-slash beacons', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db, {
      encryptionKey: ENC_KEY,
      requireEncryptionKey: true
    });
    const app = await buildApp(repo, {
      APP_ENCRYPTION_KEY: ENC_KEY,
      PUBLIC_APP_URL: ORIGIN,
      GOOGLE_CLIENT_ID: 'g_cid',
      GOOGLE_CLIENT_SECRET: 'g_csec'
    });

    // 1. R3-O2: reencryptStoredCredentials rejects a short key even on an empty DB without replacing active key
    await expect(repo.reencryptStoredCredentials('short-key')).rejects.toThrow(/at least 32 characters/i);

    const owner = await registerVerifiedUser(app, 'r3-owner@voution.test');

    // 2. R3-M2: Established account with 2FA enabled changes email -> social login STILL challenges TOTP and does NOT wipe TOTP
    const setup2fa = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/setup',
      headers: browserHeaders(owner.cookie)
    });
    expect(setup2fa.statusCode).toBe(200);
    const totpSecret = String(setup2fa.json().data.secret);
    const enable2fa = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: browserHeaders(owner.cookie),
      payload: { code: await generateCurrentTotpCode(totpSecret) }
    });
    expect(enable2fa.statusCode).toBe(200);
    const changeEmail = await app.inject({
      method: 'PATCH',
      url: '/api/v2/settings/users/profile',
      headers: browserHeaders(owner.cookie),
      payload: {
        name: 'Audit10 User',
        email: 'r3-new-email@voution.test',
        currentPassword: owner.password
      }
    });
    expect(changeEmail.statusCode).toBe(200);
    const afterEmailChange = (await repo.getUserById(owner.userId))!;
    expect(afterEmailChange.emailVerified).toBe(false);
    expect(afterEmailChange.workspace.user.emailEverVerified).toBe(true);
    expect(afterEmailChange.totpEnabled).toBe(true);

    // Trigger social login for the new unverified email -> MUST redirect to /login?oauth2fa=... and preserve TOTP
    const socStart = await app.inject({
      method: 'GET',
      url: '/api/v2/auth/oauth/google/start?mode=login'
    });
    expect(socStart.statusCode).toBe(302);
    const socState = new URL(String(socStart.headers.location)).searchParams.get('state')!;
    const socStateCookie = extractCookie(socStart.headers['set-cookie']);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'g_tok_r3' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('openidconnect.googleapis.com/v1/userinfo')) {
        return new Response(
          JSON.stringify({
            sub: 'g_sub_r3',
            email: 'r3-new-email@voution.test',
            email_verified: true,
            name: 'Audit10 User'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200 });
    });
    const socCb = await app.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/google/callback?code=g_code&state=${encodeURIComponent(socState)}`,
      headers: { cookie: socStateCookie }
    });
    expect(socCb.statusCode).toBe(302);
    expect(String(socCb.headers.location)).toContain('/login?oauth2fa=');
    const stillTotp = (await repo.getUserById(owner.userId))!;
    expect(stillTotp.totpEnabled).toBe(true);
    expect(stillTotp.totpSecret).toBe(totpSecret);

    // Complete 2FA challenge -> re-verifies new email while keeping TOTP enabled
    const oauth2faTok = new URL(String(socCb.headers.location)).searchParams.get('oauth2fa')!;
    const oauth2faCookie = extractCookie(socCb.headers['set-cookie']);
    const complete2fa = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/oauth/complete-2fa',
      headers: { cookie: oauth2faCookie, origin: ORIGIN },
      payload: { challengeToken: oauth2faTok, totpCode: await generateCurrentTotpCode(totpSecret) }
    });
    expect(complete2fa.statusCode).toBe(200);
    const verifiedAfter2fa = (await repo.getUserById(owner.userId))!;
    expect(verifiedAfter2fa.emailVerified).toBe(true);
    expect(verifiedAfter2fa.totpEnabled).toBe(true);
    const verifiedCookie = extractCookie(complete2fa.headers['set-cookie']);

    // 3. R3-M4: Archived receipt from account A is NEVER reused after switching connection to account B
    const uAcc = (await repo.getUserById(owner.userId))!;
    uAcc.workspace.brands[0].connections.twitter.connected = true;
    uAcc.workspace.brands[0].connections.twitter.accountId = 'tw_acct_A';
    uAcc.workspace.brands[0].connections.facebook.connected = false;
    uAcc.workspace.user.approvedMcpScopes = ['mcp:brands:read', 'mcp:ads:read', 'mcp:ads:write'];
    await repo.saveUser(uAcc);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_tok_A',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw_acct_A',
      accountHandle: '@acctA',
      updatedAt: new Date().toISOString()
    });
    const sentAuthHeaders: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('api.twitter.com/2/tweets') || url.includes('api.x.com/2/tweets')) {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        sentAuthHeaders.push(String(hdrs.Authorization || hdrs.authorization || ''));
        return new Response(JSON.stringify({ data: { id: `tw_id_${sentAuthHeaders.length}` } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 200 });
    });
    // Partial publish (twitter succeeds on A, facebook fails because unconnected)
    const partialPost = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: browserHeaders(verifiedCookie),
      payload: {
        blogId: owner.blogId,
        text: 'Original caption',
        scheduledAt: new Date(Date.now() - 60_000).toISOString(),
        networks: ['twitter', 'facebook'],
        status: 'DRAFT'
      }
    });
    const partialId = String(partialPost.json().data.id);
    await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${partialId}`,
      headers: browserHeaders(verifiedCookie),
      payload: { status: 'PUBLISHED' }
    });
    expect(sentAuthHeaders).toEqual(['Bearer tw_tok_A']);
    // R4-m3: Seed a checkpoint under the EXACT retry revision key for Account B (carrying Account A's
    // receipt!) so the test genuinely exercises the accountId filter, plus a same-account control for A.
    const uSwitch = (await repo.getUserById(owner.userId))!;
    uSwitch.workspace.brands[0].connections.twitter.accountId = 'tw_acct_B';
    await repo.saveUser(uSwitch);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_tok_B',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw_acct_B',
      accountHandle: '@acctB',
      updatedAt: new Date().toISOString()
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${partialId}`,
      headers: browserHeaders(verifiedCookie),
      payload: { text: 'Edited caption' }
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${partialId}`,
      headers: browserHeaders(verifiedCookie),
      payload: { text: 'Original caption', networks: ['twitter'] }
    });
    const uBeforeB = (await repo.getUserById(owner.userId))!;
    const retryPostB = uBeforeB.workspace.plannerPosts.find((p) => p.id === partialId)!;
    const retryBrandB = uBeforeB.workspace.brands[0];
    const retryRevB = await computePlannerPostRevision(postToRevisionInput(retryPostB, retryBrandB));
    const retryContentRev = await computePlannerContentRevision(retryPostB);
    uBeforeB.workspace.plannerPosts.push({
      ...retryPostB,
      id: `${partialId}-rev-${retryRevB.slice(0, 8)}`,
      status: 'FAILED',
      receiptCheckpoint: true,
      deliveryResults: [
        {
          network: 'twitter',
          status: 'PUBLISHED',
          detail: 'Checkpoint stamped for account A',
          attemptedAt: new Date().toISOString(),
          accountId: 'tw_acct_A',
          contentRevision: retryContentRev,
          acceptedParts: ['text']
        }
      ]
    });
    await repo.saveUser(uBeforeB);
    const pubOnB = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${partialId}`,
      headers: browserHeaders(verifiedCookie),
      payload: { status: 'PUBLISHED' }
    });
    expect(pubOnB.statusCode).toBe(200);
    // MUST have dispatched live to Account B (accountId filter rejected Account A's checkpoint receipt!)
    expect(sentAuthHeaders).toEqual(['Bearer tw_tok_A', 'Bearer tw_tok_B']);

    // Same-account control: checkpoint stamped for Account B under exact retry revision IS reused without dispatching.
    const controlPostRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: browserHeaders(verifiedCookie),
      payload: {
        blogId: owner.blogId,
        text: 'Same-account checkpoint control',
        scheduledAt: new Date(Date.now() - 60_000).toISOString(),
        networks: ['twitter'],
        status: 'DRAFT'
      }
    });
    const controlPostId = String(controlPostRes.json().data.id);
    const uCtrl = (await repo.getUserById(owner.userId))!;
    const ctrlPost = uCtrl.workspace.plannerPosts.find((p) => p.id === controlPostId)!;
    const ctrlRev = await computePlannerPostRevision(postToRevisionInput(ctrlPost, uCtrl.workspace.brands[0]));
    const ctrlContentRev = await computePlannerContentRevision(ctrlPost);
    uCtrl.workspace.plannerPosts.push({
      ...ctrlPost,
      id: `${controlPostId}-rev-${ctrlRev.slice(0, 8)}`,
      status: 'FAILED',
      receiptCheckpoint: true,
      deliveryResults: [
        {
          network: 'twitter',
          status: 'PUBLISHED',
          detail: 'Checkpoint stamped for account B',
          attemptedAt: new Date().toISOString(),
          accountId: 'tw_acct_B',
          contentRevision: ctrlContentRev,
          acceptedParts: ['text']
        }
      ]
    });
    await repo.saveUser(uCtrl);
    const pubCtrl = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${controlPostId}`,
      headers: browserHeaders(verifiedCookie),
      payload: { status: 'PUBLISHED' }
    });
    expect(pubCtrl.statusCode).toBe(200);
    // Same-account receipt reused -> NO extra dispatch!
    expect(sentAuthHeaders).toEqual(['Bearer tw_tok_A', 'Bearer tw_tok_B']);

    // 4. R3-M7 + R4-m1: Public OAuth refresh without client_id succeeds across APP_ENCRYPTION_KEY rotation AND after retiring APP_ENCRYPTION_KEY_PREVIOUS
    const grantPub = await mintOAuthGrant({
      app,
      cookie: verifiedCookie,
      scopes: ['mcp:brands:read'],
      confidential: false
    });
    const grantConf = await mintOAuthGrant({
      app,
      cookie: verifiedCookie,
      scopes: ['mcp:brands:read'],
      confidential: true
    });
    const rotatedKey = 'audit10_rotated_new_key_32chars_v2!!';
    const rotatedApp = await buildApp(repo, {
      APP_ENCRYPTION_KEY: rotatedKey,
      APP_ENCRYPTION_KEY_PREVIOUS: '',
      PUBLIC_APP_URL: ORIGIN
    });
    // Even after APP_ENCRYPTION_KEY_PREVIOUS is removed, public refresh without client_id still succeeds
    const refPubAfterRetire = await rotatedApp.inject({
      method: 'POST',
      url: '/oauth/token',
      payload: { grant_type: 'refresh_token', refresh_token: grantPub.refreshToken }
    });
    expect(refPubAfterRetire.statusCode).toBe(200);
    // Confidential client omitting client_id & client_secret STILL rejected with 401 invalid_client!
    const refConfNoSecret = await rotatedApp.inject({
      method: 'POST',
      url: '/oauth/token',
      payload: { grant_type: 'refresh_token', refresh_token: grantConf.refreshToken }
    });
    expect(refConfNoSecret.statusCode).toBe(401);
    expect(refConfNoSecret.json().error).toBe('invalid_client');
    // Confidential client providing its valid client_secret succeeds after previous-key retirement!
    const refConfWithSecret = await rotatedApp.inject({
      method: 'POST',
      url: '/oauth/token',
      payload: {
        grant_type: 'refresh_token',
        refresh_token: grantConf.refreshToken,
        client_secret: grantConf.clientSecret
      }
    });
    expect(refConfWithSecret.statusCode).toBe(200);
    await rotatedApp.close();

    // 5. R3-M9 & R3-M10: Failed local-file snapshot flush rolls back password reset consumption so retry succeeds, and scrub bumps CAS version
    let failFlushOnce = true;
    const flakyMemRepo = new MemoryPlatformRepository(undefined, async () => {
      if (failFlushOnce) {
        failFlushOnce = false;
        throw new Error('ENOSPC: disk full');
      }
    });
    const flakyApp = await buildApp(flakyMemRepo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    failFlushOnce = false;
    const fUser = await registerVerifiedUser(flakyApp, 'flaky-reset@voution.test');
    const flakyResetTok = 'flaky_r3_reset_tok';
    await flakyMemRepo.createPasswordReset({
      tokenHash: await sha256Hex(flakyResetTok),
      userId: fUser.userId,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      used: false,
      createdAt: new Date().toISOString()
    });
    failFlushOnce = true;
    const failedReset = await flakyApp.inject({
      method: 'POST',
      url: '/api/v2/auth/reset-password',
      payload: { token: flakyResetTok, newPassword: 'RecoveredPassword1!' }
    });
    expect(failedReset.statusCode).toBe(500);
    // Token was NOT left consumed -> retrying after disk recovers succeeds with 200!
    const retriedReset = await flakyApp.inject({
      method: 'POST',
      url: '/api/v2/auth/reset-password',
      payload: { token: flakyResetTok, newPassword: 'RecoveredPassword1!' }
    });
    expect(retriedReset.statusCode).toBe(200);
    await flakyApp.close();

    // 6. R3-m2: Edge POST /s/collect/ (trailing slash) accepts text/plain JSON beacon matching /s/collect
    const brandRec = (await repo.getUserById(owner.userId))!.workspace.brands[0];
    const edgeEnv = { DB: db, APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: 'https://voution.com' };
    const trailingBeacon = await handleEdgeApiRequest(
      new Request('https://voution.com/s/collect/', {
        method: 'POST',
        headers: {
          origin: 'https://site.example.com',
          'content-type': 'text/plain'
        },
        body: JSON.stringify({
          trackingKey: brandRec.trackingKey,
          visitorId: 'vis_r3_1',
          sessionId: 'sess_r3_1',
          eventType: 'pageview',
          path: '/pricing'
        })
      }),
      edgeEnv
    );
    expect(trailingBeacon.status).toBe(200);
    expect(trailingBeacon.headers.get('access-control-allow-origin')).toBe('*');

    await app.close();
  });

  it('CodeRabbit Round 4 regressions: trusted IPv6 proxy buckets, pre-rollout TOTP reverification, social email binding, retained-draft claim finalization, legacy task fail-closed, authGuard storage 503, operator reservation release, unconditional key rotation guard, atomic D1 drain, and Memory scrub/rollback isolation', async () => {
    // 1. R4-M1 + R4-m2: Canonical IPv6 trusted proxy equality & separate registration buckets behind trusted Cloudflare proxy
    expect(
      isTrustedProxyAddress('2001:0db8:0:0:0:0:0:1', { TRUSTED_PROXY_IPS: '2001:db8::1' })
    ).toBe(true);
    expect(
      isTrustedProxyAddress('2001:db8::2', { TRUSTED_PROXY_IPS: '2001:db8::1' })
    ).toBe(false);

    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db, { encryptionKey: ENC_KEY });
    const proxyApp = await buildApp(repo, {
      APP_ENCRYPTION_KEY: ENC_KEY,
      PUBLIC_APP_URL: ORIGIN,
      TRUST_CF_CONNECTING_IP: 'true',
      GOOGLE_CLIENT_ID: 'gid',
      GOOGLE_CLIENT_SECRET: 'gsec'
    });
    // Exhaust all 3 registration attempts for visitor network A (203.0.113.10)
    for (let i = 0; i < 3; i += 1) {
      const rA = await proxyApp.inject({
        method: 'POST',
        url: '/api/v2/auth/register',
        headers: { 'cf-connecting-ip': '203.0.113.10' },
        payload: { name: `VisA ${i}`, email: `visa-${i}@voution.test`, password: 'StrongPassword1!' }
      });
      expect(rA.statusCode).toBe(200);
    }
    const rA4 = await proxyApp.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      headers: { 'cf-connecting-ip': '203.0.113.10' },
      payload: { name: 'VisA 4', email: 'visa-4@voution.test', password: 'StrongPassword1!' }
    });
    expect(rA4.statusCode).toBe(429);
    // Visitor from distinct network B (198.51.100.20) MUST get its own registration bucket!
    const rB1 = await proxyApp.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      headers: { 'cf-connecting-ip': '198.51.100.20' },
      payload: { name: 'VisB 1', email: 'visb-1@voution.test', password: 'StrongPassword1!' }
    });
    expect(rB1.statusCode).toBe(200);

    // 2. R4-M2 + R4-M3: Pre-rollout TOTP account reverifying email (emailEverVerified=undefined) preserves TOTP & binds social verification to current email
    const preRollout = await registerVerifiedUser(proxyApp, 'prerollout-a@voution.test');
    const preRow = (await repo.getUserById(preRollout.userId))!;
    preRow.emailVerified = false;
    preRow.workspace.user.emailVerified = false;
    delete preRow.workspace.user.emailEverVerified;
    preRow.totpEnabled = true;
    preRow.totpSecret = 'JBSWY3DPEHPK3PXP';
    preRow.verificationToken = 'vrf_pre_rollout_tok';
    await repo.saveUser(preRow);

    const startSocial = await proxyApp.inject({ method: 'GET', url: '/api/v2/auth/oauth/google/start' });
    const socialState = new URL(String(startSocial.headers.location)).searchParams.get('state')!;
    const socialCookie = extractCookie(startSocial.headers['set-cookie']);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'g_pre', token_type: 'Bearer' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('openidconnect.googleapis.com/v1/userinfo')) {
        return new Response(
          JSON.stringify({
            sub: 'g-prerollout-1',
            email: 'prerollout-a@voution.test',
            email_verified: true,
            name: 'Pre Rollout'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200 });
    });

    const cbRes = await proxyApp.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/google/callback?code=c1&state=${encodeURIComponent(socialState)}`,
      headers: { cookie: socialCookie }
    });
    expect(cbRes.statusCode).toBe(302);
    const cbLoc = new URL(String(cbRes.headers.location));
    expect(cbLoc.searchParams.get('oauth2fa')).toBeTruthy();
    const challengeToken = cbLoc.searchParams.get('oauth2fa')!;
    const challengeCookie = extractCookie(cbRes.headers['set-cookie']);
    const afterCb = (await repo.getUserById(preRollout.userId))!;
    expect(afterCb.totpEnabled).toBe(true);
    expect(afterCb.totpSecret).toBe('JBSWY3DPEHPK3PXP');

    // Change account email from A -> B before completing the 2FA challenge (R4-M3): B MUST stay unverified!
    afterCb.email = 'prerollout-b@voution.test';
    afterCb.workspace.user.email = 'prerollout-b@voution.test';
    afterCb.emailVerified = false;
    afterCb.workspace.user.emailVerified = false;
    afterCb.verificationToken = 'vrf_for_email_b_only';
    await repo.saveUser(afterCb);

    const otpNow = await generateCurrentTotpCode('JBSWY3DPEHPK3PXP');
    const compRes = await proxyApp.inject({
      method: 'POST',
      url: '/api/v2/auth/oauth/complete-2fa',
      headers: browserHeaders(challengeCookie),
      payload: { challengeToken, totpCode: otpNow }
    });
    expect(compRes.statusCode).toBe(200);
    const after2fa = (await repo.getUserById(preRollout.userId))!;
    expect(after2fa.email).toBe('prerollout-b@voution.test');
    expect(after2fa.emailVerified).toBe(false);
    expect(after2fa.verificationToken).toBeTruthy();
    vi.restoreAllMocks();

    // 3. R4-M5: Archiving a mid-publish delivery while brand switches A -> B leaves retained DRAFT publishable (no 409)
    const owner = await registerVerifiedUser(proxyApp, 'r4-owner@voution.test');
    const ownerRow = (await repo.getUserById(owner.userId))!;
    ownerRow.workspace.brands[0].connections.twitter.connected = true;
    ownerRow.workspace.brands[0].connections.twitter.accountId = 'tw_r4_A';
    ownerRow.workspace.brands[0].connections.twitter.accountHandle = '@r4A';
    await repo.saveUser(ownerRow);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tok_r4_A',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw_r4_A',
      accountHandle: '@r4A',
      updatedAt: new Date().toISOString()
    });
    const draftRes = await proxyApp.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: browserHeaders(owner.cookie),
      payload: {
        blogId: owner.blogId,
        text: 'Draft switched mid-flight',
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
        networks: ['twitter'],
        status: 'DRAFT'
      }
    });
    const draftId = String(draftRes.json().data.id);
    let switchedMidFlight = false;
    const dispatchedTokens: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u.includes('api.x.com/2/tweets') || u.includes('api.twitter.com/2/tweets')) {
        const authHdr = new Headers(init?.headers).get('authorization') || '';
        dispatchedTokens.push(authHdr);
        if (!switchedMidFlight) {
          switchedMidFlight = true;
          const mid = (await repo.getUserById(owner.userId))!;
          mid.workspace.brands[0].connections.twitter.accountId = 'tw_r4_B';
          await repo.saveUser(mid);
          await repo.saveOAuthCredential({
            blogId: owner.blogId,
            userId: owner.userId,
            network: 'twitter',
            accessToken: 'tok_r4_B',
            refreshToken: null,
            expiresAt: new Date(Date.now() + 86400_000).toISOString(),
            accountId: 'tw_r4_B',
            accountHandle: '@r4B',
            updatedAt: new Date().toISOString()
          });
        }
        return new Response(JSON.stringify({ data: { id: `tw_${dispatchedTokens.length}` } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 200 });
    });

    const firstPub = await proxyApp.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${draftId}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'PUBLISHED' }
    });
    expect(firstPub.statusCode).toBe(200);
    expect(firstPub.json().data.status).toBe('DRAFT');
    // Immediately publishing the retained draft for Account B MUST succeed with 200 (not 409!)
    const secondPub = await proxyApp.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${draftId}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'PUBLISHED' }
    });
    expect(secondPub.statusCode).toBe(200);
    expect(secondPub.json().data.status).toBe('PUBLISHED');
    expect(dispatchedTokens).toEqual(['Bearer tok_r4_A', 'Bearer tok_r4_B']);
    vi.restoreAllMocks();

    // 4. R4-M8: Legacy post-linked task without contentRevision fails closed even when text/network/schedule match
    const legacyPostRes = await proxyApp.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: browserHeaders(owner.cookie),
      payload: {
        blogId: owner.blogId,
        text: 'Exact legacy text',
        scheduledAt: new Date(Date.now() + 7200_000).toISOString(),
        networks: ['twitter'],
        status: 'DRAFT'
      }
    });
    const legacyPost = legacyPostRes.json().data;
    const uLeg = (await repo.getUserById(owner.userId))!;
    uLeg.workspace.reviewTasks.unshift({
      id: 'tsk_r4_legacy_no_rev',
      blogId: owner.blogId,
      postId: legacyPost.id,
      postText: 'Exact legacy text',
      network: 'twitter',
      networks: ['twitter'],
      scheduledAt: legacyPost.scheduledAt,
      requesterEmail: owner.email,
      assigneeEmail: owner.email,
      direction: 'received',
      status: 'PENDING',
      reviewerNote: '',
      createdAt: new Date().toISOString()
    });
    await repo.saveUser(uLeg);
    const legApprove = await proxyApp.inject({
      method: 'PATCH',
      url: '/api/v2/tasks/tsk_r4_legacy_no_rev',
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED' }
    });
    expect(legApprove.statusCode).toBe(409);
    expect(legApprove.json().code).toBe('STALE_REVIEW_REVISION');
    const afterLeg = (await repo.getUserById(owner.userId))!;
    const afterLegPost = afterLeg.workspace.plannerPosts.find((p) => p.id === legacyPost.id)!;
    expect(afterLegPost.status).toBe('DRAFT');
    expect(afterLegPost.approvedRevision).toBeUndefined();

    // 5. R4-M7: Operator reconciliation releases unfinished pre-dispatch reservation & cleans pendingOpToken, but refuses ambiguous/executed tasks and API tokens
    const uRec = (await repo.getUserById(owner.userId))!;
    uRec.workspace.adCampaigns.push({
      id: 'cmp_r4_rec',
      blogId: owner.blogId,
      name: 'R4 Meta Campaign',
      platform: 'metaAds',
      status: 'ACTIVE',
      dailyBudget: 100,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      roas: 0,
      source: 'imported',
      activeStatusOps: ['op_stale_r4', 'op_other_live'],
      statusOverlapDetected: true
    });
    uRec.workspace.reviewTasks.unshift(
      {
        id: 'tsk_r4_reserved',
        blogId: owner.blogId,
        postId: '',
        postText: 'Pause campaign',
        network: 'metaAds',
        scheduledAt: new Date().toISOString(),
        requesterEmail: owner.email,
        assigneeEmail: owner.email,
        direction: 'received',
        status: 'APPROVED',
        approvedVia: 'human_session',
        actionKind: 'ad_campaign_update',
        actionPayload: { campaignId: 'cmp_r4_rec', nextStatus: 'PAUSED' },
        consumedAt: new Date().toISOString(),
        pendingOpToken: 'op_stale_r4',
        executionDetail: 'Reserved for REST ad campaign update.',
        reviewerNote: '',
        createdAt: new Date().toISOString()
      },
      {
        id: 'tsk_r4_ambiguous',
        blogId: owner.blogId,
        postId: '',
        postText: 'Ambiguous campaign update',
        network: 'metaAds',
        scheduledAt: new Date().toISOString(),
        requesterEmail: owner.email,
        assigneeEmail: owner.email,
        direction: 'received',
        status: 'APPROVED',
        approvedVia: 'human_session',
        actionKind: 'ad_campaign_update',
        consumedAt: new Date().toISOString(),
        executionDetail: 'Unconfirmed upstream Meta Ads outcome (PROVIDER_UNREACHABLE); reconcile live campaign state before retrying.',
        reviewerNote: '',
        createdAt: new Date().toISOString()
      }
    );
    await repo.saveUser(uRec);

    const apiToken = owner.apiToken;
    const apiReleaseBlocked = await proxyApp.inject({
      method: 'PATCH',
      url: '/api/v2/tasks/tsk_r4_reserved',
      headers: { authorization: `Bearer ${apiToken}` },
      payload: { status: 'APPROVED', releaseUnfinishedReservation: true }
    });
    expect(apiReleaseBlocked.statusCode).toBe(403);
    expect(apiReleaseBlocked.json().code).toBe('HUMAN_SESSION_REQUIRED');

    const ambigBlocked = await proxyApp.inject({
      method: 'PATCH',
      url: '/api/v2/tasks/tsk_r4_ambiguous',
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED', releaseUnfinishedReservation: true }
    });
    expect(ambigBlocked.statusCode).toBe(409);
    expect(ambigBlocked.json().code).toBe('TASK_ALREADY_EXECUTED');

    // Round 5: the pre-dispatch marker alone is not proof of "no write"; the operator release needs
    // the confirmed no-write record of this exact attempt (claim time + operation token).
    const markerOnlyBlocked = await proxyApp.inject({
      method: 'PATCH',
      url: '/api/v2/tasks/tsk_r4_reserved',
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED', releaseUnfinishedReservation: true }
    });
    expect(markerOnlyBlocked.statusCode).toBe(409);
    expect(markerOnlyBlocked.json().code).toBe('TASK_ALREADY_EXECUTED');
    const reservedTask = (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find(
      (t) => t.id === 'tsk_r4_reserved'
    )!;
    await recordPendingNoWriteApprovalRelease(repo, owner.userId, 'tsk_r4_reserved', {
      claimIso: reservedTask.consumedAt!,
      opToken: 'op_stale_r4',
      reservationDetail: 'Reserved for REST ad campaign update.'
    });

    const humanReleaseOk = await proxyApp.inject({
      method: 'PATCH',
      url: '/api/v2/tasks/tsk_r4_reserved',
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED', releaseUnfinishedReservation: true }
    });
    expect(humanReleaseOk.statusCode).toBe(200);
    expect(humanReleaseOk.json().reservationReleased).toBe(true);
    const afterRec = (await repo.getUserById(owner.userId))!;
    const recTask = afterRec.workspace.reviewTasks.find((t) => t.id === 'tsk_r4_reserved')!;
    expect(recTask.consumedAt).toBeUndefined();
    expect(recTask.pendingOpToken).toBeUndefined();
    const recCmp = afterRec.workspace.adCampaigns.find((c) => c.id === 'cmp_r4_rec')!;
    expect(recCmp.activeStatusOps).toEqual(['op_other_live']);
    // Round 5: the overlap flag is cleared only when no operation is left on that field.
    expect(recCmp.statusOverlapDetected).toBe(true);

    // 6. R4-M9: API-token revalidation storage failure returns 503 (never falls back to initial snapshot), and missing account returns 401
    const origGetById = repo.getUserById.bind(repo);
    const uStaleTouch = (await repo.getUserById(owner.userId))!;
    uStaleTouch.workspace.user.apiTokenLastUsedAt = new Date(Date.now() - 3600_000).toISOString();
    await repo.saveUser(uStaleTouch);
    const getByIdSpy = vi.spyOn(repo, 'getUserById').mockRejectedValueOnce(new Error('D1 read timeout'));
    const statusErr = await proxyApp.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { authorization: `Bearer ${apiToken}` }
    });
    expect(statusErr.statusCode).toBe(503);
    getByIdSpy.mockRestore();

    const missingSpy = vi.spyOn(repo, 'getUserById').mockResolvedValueOnce(null);
    const statusMissing = await proxyApp.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { authorization: `Bearer ${apiToken}` }
    });
    expect(statusMissing.statusCode).toBe(401);
    missingSpy.mockRestore();
    void origGetById;

    // 7. R4-m5: reencryptStoredCredentials rejects short key unconditionally even when requireEncryptionKey=false on an empty DB
    const { db: emptyDb } = createSqliteD1Adapter();
    const optOutRepo = new D1PlatformRepository(emptyDb, { requireEncryptionKey: false });
    await expect(optOutRepo.reencryptStoredCredentials('short-key')).rejects.toThrow(/at least 32 characters/i);

    // 8. R4-M13: Atomic verification token drain inserts & bumps user_revisions for legacy accounts missing a revision row
    const legDrain = await registerVerifiedUser(proxyApp, 'r4-drain@voution.test');
    const drainTok = 'vrf_r4_atomic_drain_tok';
    const legDrainRow = (await repo.getUserById(legDrain.userId))!;
    legDrainRow.emailVerified = false;
    legDrainRow.verificationToken = drainTok;
    await repo.saveUser(legDrainRow);
    // Simulate legacy account with no user_revisions row yet
    sqlite.prepare('DELETE FROM user_revisions WHERE user_id = ?').run(legDrain.userId);
    const preDrainSnap = (await repo.getUserById(legDrain.userId))!;
    expect(preDrainSnap.version).toBe(0);
    sqlite
      .prepare(
        `INSERT INTO web_events (id, blog_id, visitor_id, session_id, event_type, path, event_name, referrer, country_code, country_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'wev_r4_drain',
        legDrain.blogId,
        'vis_d',
        'ses_d',
        'pageview',
        `/activate-user?token=${drainTok}`,
        'pageview',
        '',
        'ID',
        'Indonesia',
        new Date().toISOString()
      );
    const scrubOut = await repo.scrubHistoricalTelemetry();
    expect(scrubOut.invalidatedTokens).toBeGreaterThanOrEqual(1);
    // Stale pre-drain snapshot (version 0) MUST fail CAS with WorkspaceConflictError
    await expect(repo.saveUser(preDrainSnap)).rejects.toBeInstanceOf(WorkspaceConflictError);
    // Fresh post-drain snapshot observes verificationToken=null and saves cleanly
    const postDrainSnap = (await repo.getUserById(legDrain.userId))!;
    expect(postDrainSnap.verificationToken).toBeNull();
    expect(postDrainSnap.version).toBeGreaterThanOrEqual(1);
    await expect(repo.saveUser(postDrainSnap)).resolves.toBeUndefined();

    // 9. R4-M14 + R4-M15: MemoryPlatformRepository rolls back atomic upsertOAuthCredential on flush error, and scrub never flushes redacted URL while token is still valid
    let blockFlush = false;
    let observedInconsistentScrub = false;
    const memSnapRepo = new MemoryPlatformRepository(undefined, async (snap) => {
      if (blockFlush) throw new Error('disk write failed');
      for (const ev of snap.webEvents) {
        if (ev.id === 'ev_scrub_r4' && !ev.path.includes('vrf_mem_scrub_r4')) {
          const u = snap.users.find((x) => x.email === 'mem-scrub@voution.test');
          if (u && u.verificationToken !== null) {
            observedInconsistentScrub = true;
          }
        }
      }
    });
    const memApp = await buildApp(memSnapRepo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const mUser = await registerVerifiedUser(memApp, 'mem-scrub@voution.test');
    const mRow = (await memSnapRepo.getUserById(mUser.userId))!;
    mRow.verificationToken = 'vrf_mem_scrub_r4';
    await memSnapRepo.saveUser(mRow);
    // Seed raw event directly through private snapshot access via saveWebEvent + direct path test
    (memSnapRepo as unknown as { data: { webEvents: Array<Record<string, unknown>> } }).data.webEvents.push({
      id: 'ev_scrub_r4',
      blogId: mUser.blogId,
      visitorId: 'v1',
      sessionId: 's1',
      eventType: 'pageview',
      path: '/activate-user?token=vrf_mem_scrub_r4',
      referrer: '',
      device: 'desktop',
      country: 'ID',
      createdAt: new Date().toISOString()
    });
    const memScrub = await memSnapRepo.scrubHistoricalTelemetry();
    expect(memScrub.invalidatedTokens).toBe(1);
    expect(observedInconsistentScrub).toBe(false);

    // Atomic upsertOAuthCredential rollback on flush failure
    const mRow2 = (await memSnapRepo.getUserById(mUser.userId))!;
    mRow2.workspace.brands[0].connections.twitter.accountId = 'tw_atomic_fail';
    blockFlush = true;
    await expect(
      memSnapRepo.saveUser(mRow2, {
        upsertOAuthCredential: {
          blogId: mUser.blogId,
          userId: mUser.userId,
          network: 'twitter',
          accessToken: 'atomic_fail_tok',
          refreshToken: null,
          expiresAt: null,
          accountId: 'tw_atomic_fail',
          accountHandle: '@fail',
          updatedAt: new Date().toISOString()
        }
      })
    ).rejects.toThrow('disk write failed');
    blockFlush = false;
    expect(await memSnapRepo.getOAuthCredential(mUser.blogId, 'twitter')).toBeNull();
    const afterFailRow = (await memSnapRepo.getUserById(mUser.userId))!;
    expect(afterFailRow.workspace.brands[0].connections.twitter.accountId).not.toBe('tw_atomic_fail');

    await memApp.close();
    await proxyApp.close();
  });
});

// Keep os import used for optional temp path diagnostics
void os.tmpdir;
