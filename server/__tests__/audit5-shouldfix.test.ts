import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { hmacSha256Hex } from '../security/crypto.js';
import { processPendingFlowDeliveries } from '../services/socialPublish.js';
import { syncBrandChannelMetrics } from '../services/socialSync.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import type { D1DatabaseLike, D1PreparedStatementLike, InboxThread } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

async function registerUser(
  app: Awaited<ReturnType<typeof buildApp>>,
  email: string,
  name: string,
  password = 'Password123!'
) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name, password }
  });
  expect(res.statusCode).toBe(200);
  const regBody = res.json();
  const cookie = extractCookie(res.headers['set-cookie']);
  const status = await app.inject({
    method: 'GET',
    url: '/api/admin/userstatus',
    headers: { cookie }
  });
  const statusBody = status.json();
  return {
    cookie,
    userId: Number(statusBody.userId),
    blogId: Number(regBody.primaryBlogId)
  };
}

describe('Audit 5 Should-Fix Findings (#93-#97 / Audit5 #11-#15)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Audit5 #11 (#93): halts webhook queueing and cancels queued automated DM dispatches when ENABLE_FLOWS is disabled globally', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { META_APP_SECRET: 'meta_flows_secret' });
    const owner = await registerUser(app, 'flows-flag@beeloft.id', 'Flows Flag Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'ig_flag_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig_flag_acct',
      accountName: '@flagbrand',
      updatedAt: new Date().toISOString()
    });

    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.flows.push({
      id: 'flw-active-flag',
      blogId: owner.blogId,
      name: 'Active Flow',
      network: 'instagram',
      commentTrigger: 'keywords',
      keywords: ['PROMO'],
      dmText: 'Promo link!',
      buttonUrl: 'https://beeloftmetric.biz.id',
      status: 'ACTIVE',
      executionsCount: 0,
      executions: []
    });
    row.workspace.inboxThreads.push({
      id: 'thr-flag-1',
      blogId: owner.blogId,
      network: 'instagram',
      channelType: 'COMMENT',
      contactName: 'Commenter',
      contactHandle: '@commenter',
      externalSenderId: 'ig_comm_1',
      status: 'UNREAD',
      updatedAt: new Date().toISOString(),
      messages: []
    });
    await repo.saveUser(row);

    // Pre-queue a pending DM BEFORE disabling ENABLE_FLOWS
    const nowIso = new Date().toISOString();
    await repo.enqueueFlowDeliveries([
      {
        deliveryKey: 'prequeued-flow-delivery-flag-test',
        userId: owner.userId,
        blogId: owner.blogId,
        flowId: 'flw-active-flag',
        threadId: 'thr-flag-1',
        network: 'instagram',
        senderId: 'ig_comm_1',
        commentId: null,
        contactHandle: '@commenter',
        triggerText: 'PROMO',
        dmPayload: 'Promo link!',
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: nowIso,
        claimedAt: null,
        lastError: null,
        createdAt: nowIso,
        updatedAt: nowIso
      }
    ]);

    // Disable ENABLE_FLOWS globally
    const meta = await repo.getGlobalMeta();
    meta.featureFlags.ENABLE_FLOWS = false;
    await repo.saveGlobalMeta(meta);

    let providerCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      providerCalls += 1;
      return new Response(JSON.stringify({ message_id: 'should_not_send' }), { status: 200 });
    });

    // 1. Pre-existing queued DM MUST NOT dispatch and MUST be cancelled
    const dispatchRes = await processPendingFlowDeliveries({
      repo,
      onlyUserId: owner.userId
    });
    expect(providerCalls).toBe(0);
    expect(dispatchRes.delivered).toBe(0);
    expect(dispatchRes.cancelled).toBe(1);

    const statusRow = sqlite
      .prepare("SELECT status FROM pending_flow_deliveries WHERE delivery_key = 'prequeued-flow-delivery-flag-test'")
      .get() as { status: string };
    expect(statusRow.status).toBe('CANCELLED');

    const afterCancel = (await repo.getUserById(owner.userId))!;
    const flagFlow = afterCancel.workspace.flows.find((f) => f.id === 'flw-active-flag')!;
    expect(flagFlow.executions.some((e) => e.status === 'SKIPPED')).toBe(true);

    // 2. New inbound comment webhook matching keyword MUST NOT queue any flow deliveries
    const webhookPayload = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_flag_acct',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'cmt_flag_101',
                text: 'Send me the PROMO please!',
                from: { id: 'ig_comm_2', username: 'new_lead' }
              }
            }
          ]
        }
      ]
    });
    const sig = await hmacSha256Hex('meta_flows_secret', webhookPayload);
    const whRes = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${sig}`
      },
      payload: webhookPayload
    });
    expect(whRes.statusCode).toBe(200);
    expect(whRes.json().triggeredFlows).toBe(0);
    expect(providerCalls).toBe(0);
    const activeQueued = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM pending_flow_deliveries WHERE status != 'CANCELLED'")
      .get() as { cnt: number };
    expect(activeQueued.cnt).toBe(0);

    await app.close();
  });

  it('Audit5 #12 (#94): avoids creating duplicate drafts when retrying a failed review task submission', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'retry-draft@beeloft.id', 'Retry Draft Owner');
    const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();

    // Step 1: Initial draft creation succeeds
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Launch draft waiting on review',
        networks: ['instagram'],
        status: 'DRAFT'
      }
    });
    expect(draftRes.statusCode).toBe(200);
    const draftId = String(draftRes.json().data.id);

    // Step 2: Retry reuses existing draftId via PATCH + creates task without POSTing a duplicate draft
    const reusePatch = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${draftId}`,
      headers: { cookie: owner.cookie },
      payload: {
        scheduledAt: futureIso,
        text: 'Launch draft waiting on review',
        networks: ['instagram'],
        status: 'DRAFT'
      }
    });
    expect(reusePatch.statusCode).toBe(200);

    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId: draftId,
        postText: 'Launch draft waiting on review',
        network: 'instagram',
        assigneeEmail: 'retry-draft@beeloft.id',
        assigneeSource: 'roster'
      }
    });
    expect(taskRes.statusCode).toBe(200);

    const posts = (await repo.getUserById(owner.userId))!.workspace.plannerPosts;
    expect(posts).toHaveLength(1);
    expect(posts[0].id).toBe(draftId);

    // Verify PlannerView.vue retains pendingReviewDraft and reuses it on retry
    const plannerSource = await fs.readFile(
      path.resolve(process.cwd(), 'src/views/app/PlannerView.vue'),
      'utf8'
    );
    expect(plannerSource).toContain('const pendingReviewDraft = ref');
    expect(plannerSource).toContain('pendingReviewDraft.value.blogId === store.activeBlogId');
    expect(plannerSource).toContain('`/api/v2/planner/posts/${pendingReviewDraft.value!.id}`');

    await app.close();
  });

  it('Audit5 #13 (#95): performs 0 deletes and 0 inserts on user_thread_message_chunks for profile edits with 120 threads, skips inbox hydration on account reads, and writes only the changed page', async () => {
    const { db: rawDb, sqlite } = createSqliteD1Adapter();
    let threadChunkSelects = 0;
    const inspectWrap = (inner: D1DatabaseLike): D1DatabaseLike => {
      const wrapStmt = (stmt: D1PreparedStatementLike, sql: string): D1PreparedStatementLike => ({
        bind(...values: unknown[]) {
          return wrapStmt(stmt.bind(...values), sql);
        },
        async first<T = Record<string, unknown>>() {
          if (sql.includes('user_thread_message_chunks')) threadChunkSelects += 1;
          return stmt.first<T>();
        },
        async all<T = Record<string, unknown>>() {
          if (sql.includes('user_thread_message_chunks')) threadChunkSelects += 1;
          return stmt.all<T>();
        },
        async run() {
          return stmt.run();
        },
        _inner: stmt
      } as D1PreparedStatementLike & { _inner: D1PreparedStatementLike });
      return {
        prepare(query: string) {
          return wrapStmt(inner.prepare(query), query);
        },
        async batch(statements: D1PreparedStatementLike[]) {
          const unwrapped = statements.map(
            (s) => (s as D1PreparedStatementLike & { _inner?: D1PreparedStatementLike })._inner ?? s
          );
          return inner.batch(unwrapped);
        },
        async exec(query: string) {
          return inner.exec(query);
        }
      };
    };

    const repo = new D1PlatformRepository(inspectWrap(rawDb));
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'delta-chunks@beeloft.id', 'Delta Chunks Owner');

    // Seed 120 one-message threads
    const row = (await repo.getUserById(owner.userId))!;
    const threads: InboxThread[] = [];
    for (let i = 0; i < 120; i += 1) {
      threads.push({
        id: `thr-delta-${String(i).padStart(3, '0')}`,
        blogId: owner.blogId,
        network: 'instagram',
        channelType: 'DM',
        contactName: `Contact ${i}`,
        contactHandle: `@contact_${i}`,
        status: 'PENDING',
        updatedAt: new Date().toISOString(),
        messages: [
          {
            id: `msg-delta-${i}`,
            sender: 'contact',
            authorName: `Contact ${i}`,
            text: `Hello from thread #${i}`,
            sentAt: new Date().toISOString()
          }
        ]
      });
    }
    row.workspace.inboxThreads = threads;
    await repo.saveUser(row);

    // Attach real SQLite triggers counting DELETEs and INSERTs on user_thread_message_chunks
    sqlite.exec(`
      CREATE TABLE _msg_chunk_audit (op TEXT NOT NULL);
      CREATE TRIGGER _trg_msg_chunk_del AFTER DELETE ON user_thread_message_chunks
      BEGIN INSERT INTO _msg_chunk_audit (op) VALUES ('DELETE'); END;
      CREATE TRIGGER _trg_msg_chunk_ins AFTER INSERT ON user_thread_message_chunks
      BEGIN INSERT INTO _msg_chunk_audit (op) VALUES ('INSERT'); END;
    `);

    const readCounts = () => {
      const del = (
        sqlite.prepare("SELECT COUNT(*) AS c FROM _msg_chunk_audit WHERE op = 'DELETE'").get() as {
          c: number;
        }
      ).c;
      const ins = (
        sqlite.prepare("SELECT COUNT(*) AS c FROM _msg_chunk_audit WHERE op = 'INSERT'").get() as {
          c: number;
        }
      ).c;
      return { deletes: del, inserts: ins };
    };
    const clearCounts = () => {
      sqlite.exec('DELETE FROM _msg_chunk_audit;');
      threadChunkSelects = 0;
    };

    // 1. Account read (GET /api/admin/userstatus) MUST NOT hydrate inbox message pages
    clearCounts();
    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: owner.cookie }
    });
    expect(statusRes.statusCode).toBe(200);
    expect(threadChunkSelects).toBe(0);

    // 2. Profile name-only edit (PATCH /api/v2/settings/users/profile): 0 reads, 0 deletes, 0 inserts on inbox message pages!
    clearCounts();
    const profileRes = await app.inject({
      method: 'PATCH',
      url: '/api/v2/settings/users/profile',
      headers: { cookie: owner.cookie },
      payload: { name: 'Renamed Owner Profile' }
    });
    expect(profileRes.statusCode).toBe(200);
    expect(threadChunkSelects).toBe(0);
    expect(readCounts()).toEqual({ deletes: 0, inserts: 0 });

    // 3. Even a full repo.getUserById + name-only saveUser MUST perform 0 deletes and 0 inserts on inbox message pages!
    const fullRow = (await repo.getUserById(owner.userId))!;
    expect(fullRow.workspace.inboxThreads).toHaveLength(120);
    clearCounts();
    fullRow.name = 'Direct Full Save Name';
    await repo.saveUser(fullRow);
    expect(readCounts()).toEqual({ deletes: 0, inserts: 0 });

    // 4. Appending 1 message to thread #57 writes ONLY thread #57 (0 deletes, 1 insert)
    clearCounts();
    fullRow.workspace.inboxThreads[57].messages.push({
      id: 'msg-delta-57-reply',
      sender: 'operator',
      authorName: 'Support',
      text: 'Single delta reply',
      sentAt: new Date().toISOString()
    });
    await repo.saveUser(fullRow);
    expect(readCounts()).toEqual({ deletes: 0, inserts: 1 });

    // 5. Full reload verifies all 120 threads + new reply remain completely intact
    const verified = (await repo.getUserById(owner.userId))!;
    expect(verified.name).toBe('Direct Full Save Name');
    expect(verified.workspace.inboxThreads).toHaveLength(120);
    expect(verified.workspace.inboxThreads[57].messages).toHaveLength(2);
    expect(verified.workspace.inboxThreads[0].messages[0].text).toBe('Hello from thread #0');
    expect(verified.workspace.inboxThreads[119].messages[0].text).toBe('Hello from thread #119');

    // 6. Verify PlannerView.vue uses paginated deleted posts endpoint
    const plannerSource = await fs.readFile(
      path.resolve(process.cwd(), 'src/views/app/PlannerView.vue'),
      'utf8'
    );
    expect(plannerSource).toContain('/api/v2/planner/deleted?blogId=${store.activeBlogId}&limit=${deletedLimit}&offset=');

    await app.close();
  });

  it('Audit5 #14 (#96): aligns local campaign form currency label and payload with brand currency', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'local-curr@beeloft.id', 'Local Currency Owner');

    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.brands[0].currency = 'IDR';
    await repo.saveUser(row);

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v2/advertising/campaigns',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        platform: 'metaAds',
        name: 'Local IDR Campaign',
        objective: 'CONVERSIONS',
        dailyBudget: 150000,
        currency: 'IDR'
      }
    });
    expect(createRes.statusCode).toBe(200);
    expect(createRes.json().data.currency).toBe('IDR');
    expect(createRes.json().data.currencyOffset).toBe(1);
    expect(createRes.json().data.dailyBudget).toBe(150000);

    // Verify AdvertisingView.vue has zero hardcoded "(USD)" budget labels and sends brand currency
    const adsSource = await fs.readFile(
      path.resolve(process.cwd(), 'src/views/app/AdvertisingView.vue'),
      'utf8'
    );
    expect(adsSource).not.toContain('(USD)');
    expect(adsSource).toContain('({{ defaultBrandCurrency }})');
    expect(adsSource).toContain('currency: defaultBrandCurrency.value');

    await app.close();
  });

  it('Audit5 #15 (#97): paginates Meta Ads campaign sync across paging.next cursors and surfaces partial fetch failures', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'meta-page@beeloft.id', 'Meta Paging Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'meta_page_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_page_1',
      accountName: 'Large Ad Account',
      updatedAt: new Date().toISOString()
    });

    const page1Campaigns = Array.from({ length: 20 }, (_, i) => ({
      id: `mc_${i + 1}`,
      name: `Campaign #${i + 1}`,
      objective: 'OUTCOME_SALES',
      status: 'ACTIVE',
      daily_budget: '100000'
    }));
    const page2Campaigns = Array.from({ length: 5 }, (_, i) => ({
      id: `mc_${i + 21}`,
      name: `Campaign #${i + 21}`,
      objective: 'OUTCOME_SALES',
      status: 'PAUSED',
      daily_budget: '50000'
    }));

    // 1. Multi-page sync imports all 25 campaigns
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('act_page_1?fields=')) {
        return new Response(JSON.stringify({ currency: 'IDR' }), { status: 200 });
      }
      if (url.includes('act_page_1/insights')) {
        return new Response(
          JSON.stringify({
            data: [{ date_start: '2026-12-01', spend: '500000', impressions: '10000', clicks: '400' }]
          }),
          { status: 200 }
        );
      }
      if (url.includes('after=cursor_page_2')) {
        return new Response(JSON.stringify({ data: page2Campaigns }), { status: 200 });
      }
      if (url.includes('act_page_1/campaigns')) {
        return new Response(
          JSON.stringify({
            data: page1Campaigns,
            paging: {
              cursors: { after: 'cursor_page_2' },
              next: 'https://graph.facebook.com/v25.0/act_page_1/campaigns?after=cursor_page_2'
            }
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const row = (await repo.getUserById(owner.userId))!;
    const brand = row.workspace.brands[0];
    brand.connections.metaAds.connected = true;
    brand.connections.metaAds.verified = true;
    brand.connections.metaAds.accountId = 'act_page_1';
    const okSync = await syncBrandChannelMetrics({
      repo,
      workspace: row.workspace,
      brand
    });
    expect(okSync.syncedNetworks).toContain('metaAds');
    expect(row.workspace.adCampaigns.filter((c) => c.platform === 'metaAds')).toHaveLength(25);
    expect(row.workspace.adCampaigns.find((c) => c.externalId === 'mc_25')?.dailyBudget).toBe(50000);
    expect(row.workspace.adCampaigns.find((c) => c.externalId === 'mc_1')?.currencyOffset).toBe(1);

    // 2. Campaign endpoint HTTP 500 surfaces partial sync failure instead of hiding it
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('act_page_1?fields=')) {
        return new Response(JSON.stringify({ currency: 'IDR' }), { status: 200 });
      }
      if (url.includes('act_page_1/insights')) {
        return new Response(
          JSON.stringify({
            data: [{ date_start: '2026-12-01', spend: '500000', impressions: '10000', clicks: '400' }]
          }),
          { status: 200 }
        );
      }
      if (url.includes('act_page_1/campaigns')) {
        return new Response(JSON.stringify({ error: { message: 'Temporary Meta outage' } }), {
          status: 500
        });
      }
      return new Response('{}', { status: 404 });
    });

    const partialSync = await syncBrandChannelMetrics({
      repo,
      workspace: row.workspace,
      brand
    });
    expect(partialSync.details.metaAds.toLowerCase()).toContain('partial');
    expect(partialSync.details.metaAds).toContain('Temporary Meta outage');

    await app.close();
  });
});
