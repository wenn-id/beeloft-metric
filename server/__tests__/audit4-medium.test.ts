import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { processPendingFlowDeliveries, publishPostToConnectedNetworks } from '../services/socialPublish.js';
import { syncSingleChannel, updateRemoteAdCampaign } from '../services/socialSync.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { lastInviteToken } from './inviteTokenHelper.js';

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

describe('Audit 4 Medium & Actionable Findings (#76-#82 / Audit #10-#16)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Audit4 #10 (#76): allows a separate ADMIN operator to view and restore a deleted brand owned by a customer', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const customer = await registerUser(app, 'customer-brand@beeloft.id', 'Customer Owner');
    const admin = await registerUser(app, 'operator-admin@beeloft.id', 'Operator Admin');
    expect(customer.userId).not.toBe(admin.userId);

    // Promote operator to ADMIN
    const adminRow = (await repo.getUserById(admin.userId))!;
    adminRow.role = 'ADMIN';
    adminRow.workspace.user.role = 'ADMIN';
    await repo.saveUser(adminRow);

    // Customer creates a second brand and deletes it
    const addRes = await app.inject({
      method: 'POST',
      url: '/api/admin/add-profile',
      headers: { cookie: customer.cookie },
      payload: { name: 'Customer Doomed Brand', timezone: 'UTC' }
    });
    const doomedBlogId = Number(addRes.json().blogId);

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/admin/delete-profile?blogId=${doomedBlogId}`,
      headers: { cookie: customer.cookie }
    });
    expect(delRes.statusCode).toBe(200);

    // Operator sees customer's deleted brand in backoffice overview
    const overviewRes = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/overview',
      headers: { cookie: admin.cookie }
    });
    expect(overviewRes.statusCode).toBe(200);
    const deletedBrands = overviewRes.json().data.deletedBrands as Array<{
      blogId: number;
      ownerUserId: number;
      ownerEmail: string;
    }>;
    const match = deletedBrands.find((b) => b.blogId === doomedBlogId);
    expect(match).toBeDefined();
    expect(match?.ownerUserId).toBe(customer.userId);
    expect(match?.ownerEmail).toBe('customer-brand@beeloft.id');

    // Operator restores customer's deleted brand (previously returned 404!)
    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/v2/backoffice/restore-brand/${doomedBlogId}`,
      headers: { cookie: admin.cookie }
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.json().ownerUserId).toBe(customer.userId);
    expect(restoreRes.json().data.deleted).toBe(false);

    const customerAfter = (await repo.getUserById(customer.userId))!;
    expect(customerAfter.workspace.brands.find((b) => b.blogId === doomedBlogId)?.deleted).toBe(false);

    await app.close();
  });

  it('Audit4 #11 (#77): enforces ENABLE_STUDIO global flag across Studio API creation, listing, and editing', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const admin = await registerUser(app, 'flag-admin@beeloft.id', 'Flag Admin');
    const adminRow = (await repo.getUserById(admin.userId))!;
    adminRow.role = 'ADMIN';
    adminRow.workspace.user.role = 'ADMIN';
    await repo.saveUser(adminRow);

    const user = await registerUser(app, 'studio-user@beeloft.id', 'Studio User');

    // Create a Studio deck while enabled -> 200
    const created = await app.inject({
      method: 'POST',
      url: '/api/v2/reporting/studio/reports',
      headers: { cookie: user.cookie },
      payload: { blogId: user.blogId, title: 'Q4 Deck' }
    });
    expect(created.statusCode).toBe(200);
    const deckId = created.json().data.id as string;

    // Admin disables ENABLE_STUDIO
    const toggleOff = await app.inject({
      method: 'PATCH',
      url: '/api/v2/backoffice/feature-flags/ENABLE_STUDIO',
      headers: { cookie: admin.cookie }
    });
    expect(toggleOff.statusCode).toBe(200);
    expect(toggleOff.json().data.ENABLE_STUDIO).toBe(false);

    // Every Studio API operation MUST now return 403 FEATURE_DISABLED
    const createBlocked = await app.inject({
      method: 'POST',
      url: '/api/v2/reporting/studio/reports',
      headers: { cookie: user.cookie },
      payload: { blogId: user.blogId, title: 'Blocked Deck' }
    });
    expect(createBlocked.statusCode).toBe(403);
    expect(createBlocked.json().code).toBe('FEATURE_DISABLED');

    const listBlocked = await app.inject({
      method: 'GET',
      url: `/api/v2/reporting/studio/reports?blogId=${user.blogId}`,
      headers: { cookie: user.cookie }
    });
    expect(listBlocked.statusCode).toBe(403);

    const editBlocked = await app.inject({
      method: 'PUT',
      url: `/api/v2/reporting/studio/versions/${deckId}/blocks`,
      headers: { cookie: user.cookie },
      payload: { title: 'Blocked Edit', blocks: [] }
    });
    expect(editBlocked.statusCode).toBe(403);

    const publicReadBlocked = await app.inject({
      method: 'GET',
      url: `/api/v2/reporting/studio/reports/${deckId}`
    });
    expect(publicReadBlocked.statusCode).toBe(403);

    await app.close();
  });

  it('Audit4 #12 (#78): prevents duplicate outbound DM sends on expired in-flight SENDING claims and recovers durable receipts before inbox rebuild', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'dm-idem@beeloft.id', 'DM Idem Owner');
    const flRes = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        name: 'Lead Magnet Flow',
        network: 'instagram',
        keywords: ['GUIDE'],
        dmText: 'Here is your guide!'
      }
    });
    const flowId = flRes.json().data.id as string;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiredClaimIso = new Date(nowMs - 5 * 60_000).toISOString();

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'ig_idem_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig-acc-idem',
      accountHandle: '@idem',
      updatedAt: nowIso
    });

    const userRow = (await repo.getUserById(owner.userId))!;
    userRow.workspace.inboxThreads.push({
      id: 'thr-idem-1',
      blogId: owner.blogId,
      network: 'instagram',
      channelType: 'COMMENT',
      contactName: 'Lead',
      contactHandle: '@lead',
      externalSenderId: 'sender-1',
      externalCommentId: 'comment-1',
      status: 'UNREAD',
      updatedAt: nowIso,
      messages: []
    });
    await repo.saveUser(userRow);

    // 1. Stale SENDING row with NO receipt -> must move to AMBIGUOUS with ZERO provider calls!
    await repo.enqueueFlowDeliveries([
      {
        deliveryKey: 'del-ambiguous-crash',
        userId: owner.userId,
        blogId: owner.blogId,
        threadId: 'thr-idem-1',
        flowId,
        network: 'instagram',
        senderId: 'sender-1',
        commentId: 'comment-1',
        contactHandle: '@lead',
        triggerText: 'GUIDE',
        dmPayload: 'Here is your guide!',
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        nextRetryAt: nowIso,
        claimedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso
      },
      {
        deliveryKey: 'del-receipt-crash',
        userId: owner.userId,
        blogId: owner.blogId,
        threadId: 'thr-idem-1',
        flowId,
        network: 'instagram',
        senderId: 'sender-1',
        commentId: 'comment-2',
        contactHandle: '@lead',
        triggerText: 'GUIDE',
        dmPayload: 'Recovered after receipt write',
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        nextRetryAt: nowIso,
        claimedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso
      },
      {
        deliveryKey: 'del-normal-send',
        userId: owner.userId,
        blogId: owner.blogId,
        threadId: 'thr-idem-1',
        flowId,
        network: 'instagram',
        senderId: 'sender-1',
        commentId: 'comment-3',
        contactHandle: '@lead',
        triggerText: 'GUIDE',
        dmPayload: 'Fresh send with idempotency key',
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        nextRetryAt: nowIso,
        claimedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso
      }
    ]);

    // Simulate in-flight crash on del-ambiguous-crash (no receipt)
    sqlite
      .prepare("UPDATE pending_flow_deliveries SET status = 'SENDING', claimed_at = ? WHERE delivery_key = 'del-ambiguous-crash'")
      .run(expiredClaimIso);

    // Simulate crash AFTER receipt persisted (inbox_recorded = 0) on del-receipt-crash
    await repo.recordFlowDeliverySent({
      deliveryKey: 'del-receipt-crash',
      providerMessageId: 'mid_already_sent_123',
      deliveryDetail: 'Delivered before crash',
      sentAt: nowIso
    });
    sqlite
      .prepare("UPDATE pending_flow_deliveries SET status = 'SENDING', claimed_at = ? WHERE delivery_key = 'del-receipt-crash'")
      .run(expiredClaimIso);

    const sentPayloads: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      sentPayloads.push({ headers, body });
      return new Response(JSON.stringify({ message_id: 'mid_fresh_456' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const res = await processPendingFlowDeliveries({ repo, nowMs });
    expect(res.ambiguous).toBe(1);
    expect(res.delivered).toBe(1);
    // ONLY del-normal-send should hit the external provider (neither ambiguous nor receipt-backed resend!)
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0].headers['Idempotency-Key']).toBe('del-normal-send');
    expect((sentPayloads[0].body.message as { metadata?: string }).metadata).toBe('del-normal-send');

    const ambRow = sqlite
      .prepare("SELECT status FROM pending_flow_deliveries WHERE delivery_key = 'del-ambiguous-crash'")
      .get() as { status: string };
    expect(ambRow.status).toBe('AMBIGUOUS');

    const recRow = sqlite
      .prepare("SELECT inbox_recorded FROM flow_delivery_receipts WHERE delivery_key = 'del-receipt-crash'")
      .get() as { inbox_recorded: number };
    expect(recRow.inbox_recorded).toBe(1);

    // Inbox thread now contains both the recovered receipt message and the fresh send message (no duplicates)
    const finalOwner = (await repo.getUserById(owner.userId))!;
    const thr = finalOwner.workspace.inboxThreads.find((t) => t.id === 'thr-idem-1')!;
    expect(thr.messages.map((m) => m.externalMessageId)).toEqual([
      'mid_already_sent_123',
      'mid_fresh_456'
    ]);

    await app.close();
  });

  it('Audit4 #13 (#79): chunks 510 trashed drafts (3,900 chars each, >2.1 MB) safely under D1 2 MB row cap and paginates deleted posts', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'big-trash@beeloft.id', 'Big Trash Owner');
    const row = (await repo.getUserById(owner.userId))!;
    const nowIso = new Date().toISOString();

    for (let i = 0; i < 510; i += 1) {
      const id = `del-draft-${String(i).padStart(4, '0')}`;
      row.workspace.deletedPosts.push({
        id,
        blogId: owner.blogId,
        scheduledAt: nowIso,
        text: `[${id}] ` + 'T'.repeat(3900),
        firstComment: '',
        media: [],
        networks: ['instagram'],
        status: 'DRAFT',
        notes: '',
        deletedAt: nowIso
      });
    }
    await repo.saveUser(row);

    const userRow = sqlite
      .prepare('SELECT LENGTH(CAST(workspace_json AS BLOB)) AS bytes FROM users WHERE user_id = ?')
      .get(owner.userId) as { bytes: number };
    expect(userRow.bytes).toBeLessThan(100_000);

    const delChunks = sqlite
      .prepare(
        `SELECT chunk_index, LENGTH(CAST(payload_json AS BLOB)) AS bytes
         FROM user_collection_chunks
         WHERE user_id = ? AND collection = 'deletedPosts'
         ORDER BY chunk_index ASC`
      )
      .all(owner.userId) as Array<{ chunk_index: number; bytes: number }>;
    expect(delChunks.length).toBeGreaterThanOrEqual(5);
    for (const ch of delChunks) {
      expect(ch.bytes).toBeLessThan(1_000_000);
    }

    // Reloading preserves all 510 trashed drafts
    const reloaded = (await repo.getUserById(owner.userId))!;
    expect(reloaded.workspace.deletedPosts).toHaveLength(510);
    expect(reloaded.workspace.deletedPosts[0].id).toBe('del-draft-0000');
    expect(reloaded.workspace.deletedPosts[509].id).toBe('del-draft-0509');

    // Paginated API endpoint returns exact final page
    const pageRes = await app.inject({
      method: 'GET',
      url: `/api/v2/planner/deleted?blogId=${owner.blogId}&limit=50&offset=500`,
      headers: { cookie: owner.cookie }
    });
    expect(pageRes.statusCode).toBe(200);
    expect(pageRes.json().total).toBe(510);
    expect(pageRes.json().data).toHaveLength(10);
    expect(pageRes.json().hasMore).toBe(false);

    await app.close();
  });

  it('Audit4 #14 (#80): upgrades Facebook publishing, reporting, and Meta Ads calls off expired v20.0 to centralized v25.0 (configurable via env)', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'meta-ver@beeloft.id', 'Meta Version Owner');
    const nowIso = new Date().toISOString();
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'facebook',
      accessToken: 'fb_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'page_123',
      accountHandle: 'Page 123',
      updatedAt: nowIso
    });
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'ads_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_123',
      accountHandle: 'Ad 123',
      updatedAt: nowIso
    });

    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes('/feed')) {
        return new Response(JSON.stringify({ id: 'fb_post_1' }), { status: 200 });
      }
      if (url.includes('/insights')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.includes('/posts')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.includes('camp_1')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: 'page_123', fan_count: 50, name: 'Page' }), { status: 200 });
    });

    const userRow = (await repo.getUserById(owner.userId))!;
    await publishPostToConnectedNetworks({
      repo,
      workspace: userRow.workspace,
      post: {
        id: 'pln-fb-v25',
        blogId: owner.blogId,
        scheduledAt: nowIso,
        text: 'Hello Graph v25',
        firstComment: '',
        media: [],
        networks: ['facebook'],
        status: 'SCHEDULED',
        notes: ''
      }
    });

    const fbCred = (await repo.getOAuthCredential(owner.blogId, 'facebook'))!;
    await syncSingleChannel({
      repo,
      workspace: userRow.workspace,
      brand: userRow.workspace.brands[0],
      network: 'facebook',
      cred: fbCred
    });

    await updateRemoteAdCampaign({
      repo,
      env: { META_GRAPH_API_VERSION: 'v26.0' },
      blogId: owner.blogId,
      campaign: {
        id: `meta-${owner.blogId}-camp_1`,
        externalId: 'camp_1',
        platform: 'metaAds',
        status: 'ACTIVE',
        dailyBudget: 20
      },
      nextStatus: 'PAUSED'
    });

    expect(requestedUrls.length).toBeGreaterThanOrEqual(5);
    expect(requestedUrls.some((u) => u.includes('/v20.0/'))).toBe(false);
    expect(requestedUrls.some((u) => u.includes('graph.facebook.com/v25.0/page_123/feed'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('graph.facebook.com/v26.0/camp_1'))).toBe(true);

    await app.close();
  });

  it('Audit4 #15 (#81): scopes Meta Ads imports per brand+provider+externalId and preserves ad account currency and minor-unit offset', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'meta-ads-scope@beeloft.id', 'Meta Ads Scope Owner');
    const addRes = await app.inject({
      method: 'POST',
      url: '/api/admin/add-profile',
      headers: { cookie: owner.cookie },
      payload: { name: 'Brand Japan', timezone: 'Asia/Tokyo' }
    });
    const brand2Id = Number(addRes.json().blogId);
    const nowIso = new Date().toISOString();

    // Both brands share the SAME Meta Ad Account act_shared_999
    for (const bId of [owner.blogId, brand2Id]) {
      await repo.saveOAuthCredential({
        blogId: bId,
        userId: owner.userId,
        network: 'metaAds',
        accessToken: 'shared_meta_tok',
        refreshToken: null,
        expiresAt: null,
        accountId: 'act_shared_999',
        accountHandle: 'Shared Agency Ad Account',
        updatedAt: nowIso
      });
    }

    let currentCurrency = 'IDR';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('fields=id,name,currency')) {
        return new Response(
          JSON.stringify({ id: 'act_shared_999', name: 'Shared Agency Ad Account', currency: currentCurrency }),
          { status: 200 }
        );
      }
      if (url.includes('/insights')) {
        return new Response(
          JSON.stringify({
            data: [{ date_start: '2026-12-01', impressions: '5000', reach: '4000', clicks: '120', spend: '500000', account_currency: currentCurrency }]
          }),
          { status: 200 }
        );
      }
      if (url.includes('/campaigns')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'camp_shared_77',
                name: 'Shared Promo',
                status: 'ACTIVE',
                objective: 'SALES',
                daily_budget: currentCurrency === 'JPY' ? '15000' : '150000',
                insights: {
                  data: [{ impressions: '5000', clicks: '120', spend: currentCurrency === 'JPY' ? '12000' : '500000', account_currency: currentCurrency }]
                }
              }
            ]
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const userRow = (await repo.getUserById(owner.userId))!;
    const cred1 = (await repo.getOAuthCredential(owner.blogId, 'metaAds'))!;
    const cred2 = (await repo.getOAuthCredential(brand2Id, 'metaAds'))!;

    // Sync Brand 1 (IDR: Meta Marketing API offset is 1 -> 150000 = 150,000 IDR)
    currentCurrency = 'IDR';
    await syncSingleChannel({
      repo,
      workspace: userRow.workspace,
      brand: userRow.workspace.brands.find((b) => b.blogId === owner.blogId)!,
      network: 'metaAds',
      cred: cred1
    });

    // Sync Brand 2 (JPY: Meta Marketing API offset is 1 -> 15000 = 15,000 JPY)
    currentCurrency = 'JPY';
    await syncSingleChannel({
      repo,
      workspace: userRow.workspace,
      brand: userRow.workspace.brands.find((b) => b.blogId === brand2Id)!,
      network: 'metaAds',
      cred: cred2
    });

    // BOTH brands MUST retain their own independent campaign records without overwriting each other!
    const b1Camp = userRow.workspace.adCampaigns.find(
      (c) => c.blogId === owner.blogId && c.externalId === 'camp_shared_77'
    );
    const b2Camp = userRow.workspace.adCampaigns.find(
      (c) => c.blogId === brand2Id && c.externalId === 'camp_shared_77'
    );
    expect(b1Camp).toBeDefined();
    expect(b2Camp).toBeDefined();
    expect(b1Camp?.id).not.toBe(b2Camp?.id);
    expect(b1Camp?.currency).toBe('IDR');
    expect(b1Camp?.currencyOffset).toBe(1);
    expect(b1Camp?.dailyBudget).toBe(150000);
    expect(b2Camp?.currency).toBe('JPY');
    expect(b2Camp?.currencyOffset).toBe(1);
    expect(b2Camp?.dailyBudget).toBe(15000);

    await app.close();
  });

  it('Audit4 #16 (#82): lists eligible brand reviewers and assigns composer review requests to the designated client reviewer instead of self-assigning', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'planner-author@beeloft.id', 'Planner Author');
    const client = await registerUser(app, 'client-approver@beeloft.id', 'Client Approver');

    // Invite client as CLIENT_REVIEWER and accept invitation
    const invRes = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: owner.cookie },
      payload: {
        name: 'Client Approver',
        email: 'client-approver@beeloft.id',
        role: 'CLIENT_REVIEWER',
        kind: 'client',
        assignedBrands: [owner.blogId]
      }
    });
    expect(invRes.statusCode).toBe(200);
    const inviteToken = lastInviteToken();

    const accRes = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      headers: { cookie: client.cookie },
      payload: { token: inviteToken, password: 'Password123!' }
    });
    expect(accRes.statusCode).toBe(200);

    // Reviewers endpoint puts CLIENT_REVIEWER first as default
    const revRes = await app.inject({
      method: 'GET',
      url: `/api/v2/tasks/reviewers?blogId=${owner.blogId}`,
      headers: { cookie: owner.cookie }
    });
    expect(revRes.statusCode).toBe(200);
    expect(revRes.json().data[0]).toMatchObject({
      email: 'client-approver@beeloft.id',
      role: 'CLIENT_REVIEWER',
      isDefault: true
    });

    // Submitting a composer-shaped request (omitting assigneeEmail) assigns to the designated client reviewer, NOT the author!
    const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();
    const createPost = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Campaign draft for client review',
        networks: ['instagram'],
        status: 'DRAFT'
      }
    });
    const postId = createPost.json().data.id as string;

    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId,
        postText: 'Campaign draft for client review',
        network: 'instagram',
        scheduledAt: futureIso
      }
    });
    expect(taskRes.statusCode).toBe(200);
    expect(taskRes.json().data.assigneeEmail).toBe('client-approver@beeloft.id');

    // Client reviewer immediately sees it under received tasks and can approve it
    const clientReceived = await app.inject({
      method: 'GET',
      url: `/api/v2/tasks?blogId=${owner.blogId}&filter=received`,
      headers: { cookie: client.cookie }
    });
    expect(clientReceived.statusCode).toBe(200);
    expect(clientReceived.json().data).toHaveLength(1);
    expect(clientReceived.json().data[0].postId).toBe(postId);

    await app.close();
  });
});
