import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildApp } from '../app.js';
import { handleEdgeScheduled } from '../cloudflare/edgeRouter.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { hmacSha256Hex } from '../security/crypto.js';
import { publishPostToConnectedNetworks } from '../services/oauthAndSocial.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { NodeFilePlatformRepository } from '../storage/nodeFileRepository.js';
import type { D1DatabaseLike, D1PreparedStatementLike } from '../types.js';
import workerEntry from '../../worker/index.js';

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.map((item) => item.split(';')[0]).join('; ');
}

function createSqliteD1Adapter(): { db: D1DatabaseLike; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');

  class SqlitePrepared implements D1PreparedStatementLike {
    private params: unknown[] = [];

    constructor(private readonly sql: string) {}

    bind(...values: unknown[]): D1PreparedStatementLike {
      const next = new SqlitePrepared(this.sql);
      next.params = values.map((v) => (v === undefined ? null : v));
      return next;
    }

    private executeSync(): { results: Record<string, unknown>[]; success: boolean } {
      const stmt = raw.prepare(this.sql);
      const trimmed = this.sql.trim().toUpperCase();
      const returnsRows =
        trimmed.startsWith('SELECT') ||
        trimmed.startsWith('PRAGMA') ||
        /\bRETURNING\b/i.test(this.sql);

      if (returnsRows) {
        const rows = stmt.all(...(this.params as never[])) as Record<string, unknown>[];
        return { results: rows, success: true };
      }
      stmt.run(...(this.params as never[]));
      return { results: [], success: true };
    }

    async first<T = Record<string, unknown>>(): Promise<T | null> {
      const { results } = this.executeSync();
      return (results[0] as T | undefined) ?? null;
    }

    async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
      const { results } = this.executeSync();
      return { results: results as T[] };
    }

    async run(): Promise<{ success: boolean }> {
      const { success } = this.executeSync();
      return { success };
    }

    _runInTransaction(): { results: Record<string, unknown>[]; success: boolean } {
      return this.executeSync();
    }
  }

  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatementLike {
      return new SqlitePrepared(query);
    },
    async batch(statements: D1PreparedStatementLike[]): Promise<unknown[]> {
      raw.exec('BEGIN');
      try {
        const out: unknown[] = [];
        for (const stmt of statements) {
          out.push((stmt as SqlitePrepared)._runInTransaction());
        }
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(query: string): Promise<unknown> {
      raw.exec(query);
      return { ok: true };
    }
  };

  return { db, raw };
}

describe('Audit Remediation Issues #11 through #15 (Real SQLite D1 + API + Worker)', { timeout: 20000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('executes SQL migrations 0001..0004 idempotently twice on real SQLite', async () => {
    const { raw } = createSqliteD1Adapter();
    const migDir = path.resolve(process.cwd(), 'migrations');
    const files = [
      '0001_production_schema.sql',
      '0002_hardening_sequences_and_ratelimits.sql',
      '0003_concurrency_counters_and_billing.sql',
      '0004_scheduler_webhooks_and_memberships.sql'
    ];

    for (let pass = 0; pass < 2; pass += 1) {
      for (const file of files) {
        const sql = await fs.readFile(path.join(migDir, file), 'utf-8');
        expect(() => raw.exec(sql)).not.toThrow();
      }
    }

    const tables = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const names = new Set(tables.map((t) => t.name));
    expect(names.has('scheduled_posts')).toBe(true);
    expect(names.has('user_plan_expiries')).toBe(true);
    expect(names.has('processed_webhook_events')).toBe(true);
    expect(names.has('brand_memberships')).toBe(true);
  });

  it('Issue #11: blocks PUBLISHED status on missing credentials or unsupported networks, records per-destination results, and succeeds on provider acceptance', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Pub Studio', email: 'pub11@beeloft.test', password: 'PubPassword123' }
    });
    const userId = reg.json().user.userId as number;
    const blogId = reg.json().primaryBlogId as number;
    const user = (await repo.getUserById(userId))!;

    // 1. Missing credential -> FAILED, no fake topPosts row
    const missingCredPost = {
      id: 'pln-missing-1',
      blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Post without connected X account',
      firstComment: '',
      media: [],
      networks: ['twitter' as const],
      status: 'SCHEDULED' as const,
      notes: ''
    };
    const rMissing = await publishPostToConnectedNetworks({
      repo,
      workspace: user.workspace,
      post: missingCredPost
    });
    expect(rMissing.allSucceeded).toBe(false);
    expect(missingCredPost.status).toBe('FAILED');
    expect(rMissing.deliveryResults[0].status).toBe('FAILED');
    expect(rMissing.deliveryResults[0].detail).toContain('Missing');
    expect(user.workspace.topPosts).toHaveLength(0);

    // 2. Unsupported network (TikTok) -> FAILED with UNSUPPORTED destination status, no fake topPosts row
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'tiktok',
      accessToken: 'tt_token_read_only',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tt-open-1',
      accountHandle: '@tt_biz',
      updatedAt: new Date().toISOString()
    });
    const unsupportedPost = {
      id: 'pln-unsup-1',
      blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Post targeting unsupported Twitch direct publish',
      firstComment: '',
      media: [],
      networks: ['twitch' as const],
      status: 'SCHEDULED' as const,
      notes: ''
    };
    const rUnsup = await publishPostToConnectedNetworks({
      repo,
      workspace: user.workspace,
      post: unsupportedPost
    });
    expect(rUnsup.allSucceeded).toBe(false);
    expect(unsupportedPost.status).toBe('FAILED');
    expect(rUnsup.deliveryResults[0].status).toBe('UNSUPPORTED');
    expect(user.workspace.topPosts).toHaveLength(0);

    // 3. Real connected credential + mocked HTTP 201 provider acceptance -> PUBLISHED + real topPosts entry
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'twitter',
      accessToken: 'tw_real_write_token',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw-100',
      accountHandle: '@pub_studio',
      updatedAt: new Date().toISOString()
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 'tweet_ok_1' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    const livePost = {
      id: 'pln-live-1',
      blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Verified live tweet',
      firstComment: '',
      media: [],
      networks: ['twitter' as const],
      status: 'SCHEDULED' as const,
      notes: ''
    };
    const rLive = await publishPostToConnectedNetworks({
      repo,
      workspace: user.workspace,
      post: livePost
    });
    expect(rLive.allSucceeded).toBe(true);
    expect(livePost.status).toBe('PUBLISHED');
    expect(rLive.deliveryResults[0].status).toBe('PUBLISHED');
    expect(user.workspace.topPosts.some((tp) => tp.id === 'tp-pln-live-1-twitter')).toBe(true);

    await app.close();
  });

  it('Issue #12: queries only due scheduled_posts without scanning all users and prevents double-publish across overlapping runs', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    // Register 4 idle users + 1 user with a due post (distinct client IPs per tenant)
    const users: Array<{ cookie: string; blogId: number; userId: number }> = [];
    for (let i = 1; i <= 5; i += 1) {
      const reg = await app.inject({
        method: 'POST',
        url: '/api/v2/auth/register',
        headers: { 'cf-connecting-ip': `198.51.100.${i}` },
        payload: {
          name: `Tenant ${i}`,
          email: `tenant12_${i}@beeloft.test`,
          password: 'TenantPassword123'
        }
      });
      users.push({
        cookie: extractCookieHeader(reg.headers['set-cookie']),
        blogId: reg.json().primaryBlogId as number,
        userId: reg.json().user.userId as number
      });
    }

    const activeTenant = users[2];
    await repo.saveOAuthCredential({
      blogId: activeTenant.blogId,
      userId: activeTenant.userId,
      network: 'twitter',
      accessToken: 'tw_token_sched_12',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw-sched-12',
      accountHandle: '@tenant3',
      updatedAt: new Date().toISOString()
    });

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: activeTenant.cookie },
      payload: {
        blogId: activeTenant.blogId,
        scheduledAt: new Date(Date.now() - 60_000).toISOString(),
        text: 'Due post for atomic claim test',
        networks: ['twitter']
      }
    });
    expect(createRes.statusCode).toBe(200);
    const postId = createRes.json().data.id as string;

    let upstreamDispatchCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      upstreamDispatchCount += 1;
      await new Promise((r) => setTimeout(r, 40));
      return new Response(JSON.stringify({ data: { id: 'tweet_atomic_1' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const listUsersSpy = vi.spyOn(repo, 'listUsers');
    const loadedUserIds: number[] = [];
    const origGetUserById = repo.getUserById.bind(repo);
    vi.spyOn(repo, 'getUserById').mockImplementation(async (uid) => {
      loadedUserIds.push(uid);
      return origGetUserById(uid);
    });

    // Fire 2 overlapping global cron runs + 1 overlapping manual Publish PATCH simultaneously
    const [cron1, cron2, manualPatch] = await Promise.all([
      runScheduledJobs(repo),
      runScheduledJobs(repo),
      app.inject({
        method: 'PATCH',
        url: `/api/v2/planner/posts/${postId}`,
        headers: { cookie: activeTenant.cookie },
        payload: { status: 'PUBLISHED' }
      })
    ]);

    // Global cron NEVER scanned all users via listUsers() and never loaded idle users 1, 2, 4, 5
    expect(listUsersSpy).toHaveBeenCalledTimes(0);
    expect(new Set(loadedUserIds)).toEqual(new Set([activeTenant.userId]));

    // Upstream social API was called EXACTLY ONCE across all 3 concurrent triggers!
    expect(upstreamDispatchCount).toBe(1);
    expect(cron1.publishedCount + cron2.publishedCount + (manualPatch.statusCode === 200 ? 1 : 0)).toBeGreaterThanOrEqual(1);

    const savedUser = (await origGetUserById(activeTenant.userId))!;
    const savedPost = savedUser.workspace.plannerPosts.find((p) => p.id === postId);
    expect(savedPost?.status).toBe('PUBLISHED');

    await app.close();
  });

  it('Issue #13: parses official Meta webhook envelopes, deduplicates replays, and dispatches real outbound DM/Inbox replies', async () => {
    const metaSecret = 'meta_wh_secret_issue13';
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { META_APP_SECRET: metaSecret });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Meta Inbox Brand', email: 'meta13@beeloft.test', password: 'MetaPassword123' }
    });
    const cookie = extractCookieHeader(reg.headers['set-cookie']);
    const blogId = reg.json().primaryBlogId as number;
    const userId = reg.json().user.userId as number;

    // Connect Instagram Direct account (igdirect: prefix) with account_id matching Meta webhook entry.id
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'instagram',
      accessToken: 'igdirect:IGQ_REAL_INBOX_TOKEN',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: '178414555000',
      accountHandle: '@brand_store',
      updatedAt: new Date().toISOString()
    });

    // Create active Comment-to-DM Flow
    const flowRes = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'Auto Catalog DM',
        network: 'instagram',
        commentTrigger: 'withKeywords',
        keywords: ['KATALOG'],
        dmText: 'Halo kak, ini katalog lengkap kami:',
        buttonUrl: 'https://beeloftmetric.biz.id/bio/katalog'
      }
    });
    expect(flowRes.statusCode).toBe(200);

    const sentRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
    let failNextFetch = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sentRequests.push({ url, body });
      if (failNextFetch) {
        failNextFetch = false;
        return new Response(JSON.stringify({ error: { message: 'Upstream Meta rate limit' } }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ id: 'ig_msg_9001', message_id: 'ig_msg_9001' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    // 1. Official Meta Instagram Comment webhook envelope
    const metaCommentPayload = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: '178414555000',
          time: Math.floor(Date.now() / 1000),
          changes: [
            {
              field: 'comments',
              value: {
                id: 'cmt_meta_001',
                from: { id: 'ig_sender_77', username: 'dina_shop' },
                text: 'Kak minta info KATALOG dong'
              }
            }
          ]
        }
      ]
    });
    const commentSig = await hmacSha256Hex(metaSecret, metaCommentPayload);

    const wh1 = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${commentSig}`
      },
      payload: metaCommentPayload
    });
    expect(wh1.statusCode).toBe(200);
    expect(wh1.json().processedEvents).toBe(1);
    expect(wh1.json().triggeredFlows).toBe(1);
    expect(wh1.json().deliveredFlows).toBe(1);
    const threadId = wh1.json().threadId as string;
    expect(threadId).toBeTruthy();

    // Flow dispatched real outbound DM to graph.instagram.com/v25.0/me/messages with stripped token
    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0].url).toBe('https://graph.instagram.com/v25.0/me/messages');
    expect(sentRequests[0].body.access_token).toBe('IGQ_REAL_INBOX_TOKEN');
    expect(sentRequests[0].body.recipient).toEqual({ comment_id: 'cmt_meta_001' });

    // 2. Replaying the identical Meta webhook event is deduplicated cleanly
    const whReplay = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${commentSig}`
      },
      payload: metaCommentPayload
    });
    expect(whReplay.statusCode).toBe(200);
    expect(whReplay.json().processedEvents).toBe(0);
    expect(whReplay.json().deduplicatedEvents).toBe(1);
    expect(sentRequests).toHaveLength(1);

    // 3. Official Meta DM webhook envelope creates a DM thread
    const metaDmPayload = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: '178414555000',
          messaging: [
            {
              sender: { id: 'ig_dm_user_88' },
              recipient: { id: '178414555000' },
              message: { mid: 'm_dm_555', text: 'Halo kak, stok masih ada?' }
            }
          ]
        }
      ]
    });
    const dmSig = await hmacSha256Hex(metaSecret, metaDmPayload);
    const whDm = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${dmSig}`
      },
      payload: metaDmPayload
    });
    expect(whDm.statusCode).toBe(200);
    expect(whDm.json().processedEvents).toBe(1);

    // 4. Manual Inbox reply succeeds -> SENT, then upstream failure -> FAILED
    const replyOk = await app.inject({
      method: 'POST',
      url: `/api/v2/inbox/threads/${threadId}/messages`,
      headers: { cookie },
      payload: { text: 'Sudah kami kirim lewat DM ya kak!' }
    });
    expect(replyOk.statusCode).toBe(200);
    expect(replyOk.json().delivery.status).toBe('SENT');
    expect(sentRequests[1].url).toBe('https://graph.instagram.com/v25.0/cmt_meta_001/replies');

    failNextFetch = true;
    const replyFail = await app.inject({
      method: 'POST',
      url: `/api/v2/inbox/threads/${threadId}/messages`,
      headers: { cookie },
      payload: { text: 'Second reply hitting upstream 429' }
    });
    expect(replyFail.statusCode).toBe(200);
    expect(replyFail.json().delivery.status).toBe('FAILED');
    expect(replyFail.json().delivery.detail).toContain('rate limit');
    const msgs = replyFail.json().data.messages as Array<{ deliveryStatus?: string }>;
    expect(msgs[msgs.length - 1].deliveryStatus).toBe('FAILED');

    await app.close();
  });

  it('Issue #14: grants accepted collaborators role-scoped access to assigned owner brands, blocks unassigned brands, and revokes on removal', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    // Owner registers and creates a 2nd brand (assigned vs unassigned)
    const ownerReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Agency Owner', email: 'owner14@beeloft.test', password: 'OwnerPassword123' }
    });
    const ownerCookie = extractCookieHeader(ownerReg.headers['set-cookie']);
    const assignedBlogId = ownerReg.json().primaryBlogId as number;

    const secretBrandRes = await app.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: { cookie: ownerCookie },
      payload: { name: 'Owner Secret Brand' }
    });
    expect(secretBrandRes.statusCode).toBe(200);
    const unassignedBlogId = secretBrandRes.json().data.blogId as number;

    // Owner invites Editor & Client Viewer ONLY to assignedBlogId
    const invEditor = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: ownerCookie },
      payload: {
        name: 'Brand Editor',
        email: 'editor14@agency.test',
        role: 'EDITOR',
        assignedBrands: [assignedBlogId]
      }
    });
    expect(invEditor.statusCode).toBe(200);
    const editorMemberId = invEditor.json().data.id as string;
    const editorToken = new URL(invEditor.json().inviteUrl as string).searchParams.get('token')!;

    const invViewer = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: ownerCookie },
      payload: {
        name: 'Client Viewer',
        email: 'viewer14@client.test',
        role: 'CLIENT_VIEWER',
        assignedBrands: [assignedBlogId]
      }
    });
    const viewerToken = new URL(invViewer.json().inviteUrl as string).searchParams.get('token')!;

    // Both collaborators accept their invitations
    const accEditor = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: editorToken, password: 'EditorPassword123' }
    });
    expect(accEditor.statusCode).toBe(200);
    expect(accEditor.json().primaryBlogId).toBe(assignedBlogId);
    const editorCookie = extractCookieHeader(accEditor.headers['set-cookie']);

    const accViewer = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: viewerToken, password: 'ViewerPassword123' }
    });
    expect(accViewer.statusCode).toBe(200);
    const viewerCookie = extractCookieHeader(accViewer.headers['set-cookie']);

    // Editor sees assigned owner brand in /api/admin/userstatus & /api/v2/brands, NOT unassigned brand
    const edStatus = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: editorCookie }
    });
    const edBrands = edStatus.json().brands as Array<{ blogId: number; isShared?: boolean; accessRole?: string }>;
    expect(edBrands.some((b) => b.blogId === assignedBlogId && b.isShared && b.accessRole === 'EDITOR')).toBe(true);
    expect(edBrands.some((b) => b.blogId === unassignedBlogId)).toBe(false);

    // Editor can operate (schedule post + read summary) on assigned owner brand
    const edPost = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: editorCookie },
      payload: {
        blogId: assignedBlogId,
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
        text: 'Collaborator scheduled post on owner brand',
        networks: ['twitter']
      }
    });
    expect(edPost.statusCode).toBe(200);

    // Owner sees the post scheduled by the collaborator in their own workspace
    const ownerPosts = await app.inject({
      method: 'GET',
      url: `/api/v2/planner/posts?blogId=${assignedBlogId}`,
      headers: { cookie: ownerCookie }
    });
    expect(ownerPosts.json().data.some((p: { text: string }) => p.text.includes('Collaborator scheduled'))).toBe(true);

    // Editor CANNOT access Owner's unassigned brand (404)
    const edForbiddenBrand = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${unassignedBlogId}`,
      headers: { cookie: editorCookie }
    });
    expect(edForbiddenBrand.statusCode).toBe(404);

    // Viewer can read assigned brand (200), but write mutations return 403
    const viewerRead = await app.inject({
      method: 'GET',
      url: `/api/v2/planner/posts?blogId=${assignedBlogId}`,
      headers: { cookie: viewerCookie }
    });
    expect(viewerRead.statusCode).toBe(200);

    const viewerWrite = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: viewerCookie },
      payload: {
        blogId: assignedBlogId,
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
        text: 'Viewer should be blocked',
        networks: ['twitter']
      }
    });
    expect(viewerWrite.statusCode).toBe(403);

    // Removing the Editor immediately revokes access to assignedBlogId
    const removeRes = await app.inject({
      method: 'DELETE',
      url: `/api/v2/user-management/${editorMemberId}`,
      headers: { cookie: ownerCookie }
    });
    expect(removeRes.statusCode).toBe(200);

    const edAfterRevoke = await app.inject({
      method: 'GET',
      url: `/api/v2/planner/posts?blogId=${assignedBlogId}`,
      headers: { cookie: editorCookie }
    });
    expect(edAfterRevoke.statusCode).toBe(404);

    const edBrandsAfter = await app.inject({
      method: 'GET',
      url: '/api/v2/brands',
      headers: { cookie: editorCookie }
    });
    expect((edBrandsAfter.json().data as Array<{ blogId: number }>).some((b) => b.blogId === assignedBlogId)).toBe(false);

    await app.close();
  });

  it('Issue #15: fails closed with 503 when D1 is unbound on Edge Worker and refuses to wipe corrupt local DB JSON files', async () => {
    // 1. Worker without env.DB (and without explicit ALLOW_EPHEMERAL_MEMORY_FALLBACK) MUST fail closed with 503
    const readyRes = await workerEntry.fetch(
      new Request('https://beeloftmetric.biz.id/api/v2/system/readiness'),
      {}
    );
    expect(readyRes.status).toBe(503);
    expect((await readyRes.json()).d1Bound).toBe(false);

    const signupRes = await workerEntry.fetch(
      new Request('https://beeloftmetric.biz.id/api/v2/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ghost', email: 'ghost@test.io', password: 'GhostPassword123' })
      }),
      {}
    );
    expect(signupRes.status).toBe(503);

    await expect(handleEdgeScheduled({})).rejects.toThrow(/D1/);

    // 2. NodeFilePlatformRepository refuses to wipe a corrupt JSON database file
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'beeloft-corrupt-'));
    try {
      const corruptPath = path.join(tmpDir, 'corrupt-db.json');
      const corruptPayload = '{ "users": [ broken-json-snapshot';
      await fs.writeFile(corruptPath, corruptPayload, 'utf-8');

      const corruptRepo = new NodeFilePlatformRepository(corruptPath);
      await expect(corruptRepo.ensureReady()).rejects.toThrow(/Corrupt local database JSON/);

      // Original corrupt file contents remain untouched on disk for operator recovery
      expect(await fs.readFile(corruptPath, 'utf-8')).toBe(corruptPayload);

      // 3. Missing file (ENOENT) initializes cleanly and writes atomically leaving no leftover .tmp files
      const freshPath = path.join(tmpDir, 'fresh-db.json');
      const freshRepo = new NodeFilePlatformRepository(freshPath);
      await freshRepo.ensureReady();
      const files = await fs.readdir(tmpDir);
      expect(files).toContain('fresh-db.json');
      expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
