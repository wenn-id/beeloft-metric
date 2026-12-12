import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { hmacSha256Hex, sha256Hex } from '../security/crypto.js';
import { fulfillPaidOrder } from '../services/billing.js';
import { publishPostToConnectedNetworks } from '../services/socialPublish.js';
import { utcIsoToZonedLocal } from '../services/timezone.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createCleanUserWorkspace } from '../workspaceTemplate.js';
import type { PaymentOrderRow } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { lastInviteToken } from './inviteTokenHelper.js';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');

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

describe('Re-audit High Blockers (#32-#40 / Audit #1-#9)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Re-audit #1 (#32): backfills scheduled_posts, plan expiries, AutoLists, memberships, and invoices on schema upgrade without saving workspaces', async () => {
    const { db, sqlite } = createSqliteD1Adapter();

    // 1. Apply ONLY pre-0004 migrations (0001..0003) to simulate an existing production DB before upgrade
    for (const file of [
      '0001_production_schema.sql',
      '0002_hardening_sequences_and_ratelimits.sql',
      '0003_concurrency_counters_and_billing.sql'
    ]) {
      sqlite.exec(await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }

    const nowIso = new Date().toISOString();
    const pastUtcIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const pastJakartaLocal = utcIsoToZonedLocal(pastUtcIso, 'Asia/Jakarta');
    const expiredIso = new Date(Date.now() - 2 * 86400 * 1000).toISOString();

    const ownerWs = createCleanUserWorkspace({
      userId: 100101,
      blogId: 900101,
      email: 'legacy-owner@beeloft.id',
      name: 'Legacy Owner',
      apiToken: 'bm_live_legacy_owner',
      plan: 'STARTER',
      startTrial: false,
      isAdmin: false,
      emailVerified: true,
      origin: 'https://beeloftmetric.biz.id'
    });
    ownerWs.brands[0].timezone = 'Asia/Jakarta';
    ownerWs.user.validUntil = expiredIso;
    ownerWs.plannerPosts.push({
      id: 'pln-legacy-due',
      blogId: 900101,
      scheduledAt: pastJakartaLocal,
      text: 'Legacy scheduled post before migration 0004',
      firstComment: '',
      media: [],
      networks: ['twitter'],
      status: 'SCHEDULED',
      notes: ''
    });
    ownerWs.autolists.push({
      id: 'al-legacy-1',
      blogId: 900101,
      name: 'Legacy Evergreen',
      active: true,
      networks: ['twitter'],
      scheduleRule: 'Every 5 minutes',
      postsCount: 1,
      entries: [{ id: 'ale-1', text: 'Evergreen item 1' }],
      cursor: 0,
      nextRunAt: pastUtcIso,
      lastRunAt: null
    });
    ownerWs.teamMembers.push({
      id: 'tm-legacy-collab',
      name: 'Legacy Collab',
      email: 'legacy-collab@beeloft.id',
      role: 'EDITOR',
      kind: 'team',
      assignedBrands: [900101],
      status: 'ACTIVE'
    });

    const collabWs = createCleanUserWorkspace({
      userId: 100102,
      blogId: 900102,
      email: 'legacy-collab@beeloft.id',
      name: 'Legacy Collab',
      apiToken: 'bm_live_legacy_collab',
      plan: 'FREE',
      startTrial: false,
      isAdmin: false,
      emailVerified: true,
      origin: 'https://beeloftmetric.biz.id'
    });

    sqlite
      .prepare(
        `INSERT INTO users (user_id, email, name, password_hash, password_salt, api_token, totp_secret, totp_enabled, plan, status, email_verified, verification_token, role, workspace_json, created_at, updated_at)
         VALUES (?, ?, ?, 'h', 's', ?, NULL, 0, ?, 'ACTIVE', 1, NULL, 'USER', ?, ?, ?)`
      )
      .run(100101, 'legacy-owner@beeloft.id', 'Legacy Owner', 'bm_live_legacy_owner', 'STARTER', JSON.stringify(ownerWs), nowIso, nowIso);
    sqlite
      .prepare(
        `INSERT INTO users (user_id, email, name, password_hash, password_salt, api_token, totp_secret, totp_enabled, plan, status, email_verified, verification_token, role, workspace_json, created_at, updated_at)
         VALUES (?, ?, ?, 'h', 's', ?, NULL, 0, ?, 'ACTIVE', 1, NULL, 'USER', ?, ?, ?)`
      )
      .run(100102, 'legacy-collab@beeloft.id', 'Legacy Collab', 'bm_live_legacy_collab', 'FREE', JSON.stringify(collabWs), nowIso, nowIso);
    sqlite
      .prepare("INSERT INTO platform_meta (key, value_json) VALUES ('global', ?)")
      .run(
        JSON.stringify({
          coupons: [],
          invoices: [
            {
              id: 'INV-LEGACY-001',
              date: '2026-11-30',
              customerEmail: 'legacy-owner@beeloft.id',
              plan: 'STARTER',
              amountUsd: 19,
              status: 'PAID'
            }
          ],
          featureFlags: {},
          apiCallsToday: 0,
          apiCallsDate: nowIso.slice(0, 10)
        })
      );

    // 2. Apply migrations 0004..0006, then reapply ALL 0001..0006 to prove full idempotency
    const allMigrations = [
      '0001_production_schema.sql',
      '0002_hardening_sequences_and_ratelimits.sql',
      '0003_concurrency_counters_and_billing.sql',
      '0004_scheduler_webhooks_and_memberships.sql',
      '0005_autolist_schedules.sql',
      '0006_invoices_and_hardening.sql'
    ];
    for (const file of allMigrations.slice(3)) {
      sqlite.exec(await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }
    for (const file of allMigrations) {
      sqlite.exec(await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }

    // 3. Exercise current production D1 repository WITHOUT saving any workspace first
    const repo = new D1PlatformRepository(db);
    const duePosts = await repo.listDueScheduledPosts(new Date().toISOString());
    expect(duePosts.some((p) => p.postId === 'pln-legacy-due')).toBe(true);

    const dueAutoLists = await repo.listDueAutoLists(new Date().toISOString());
    expect(dueAutoLists.some((a) => a.autolistId === 'al-legacy-1')).toBe(true);

    const expiredUsers = await repo.listExpiredPlanUserIds(new Date().toISOString());
    expect(expiredUsers).toContain(100101);

    const memberships = await repo.listBrandMembershipsForUser(100102);
    expect(memberships.some((m) => m.blogId === 900101 && m.role === 'EDITOR')).toBe(true);

    const invoices = await repo.listInvoices();
    expect(invoices.some((i) => i.id === 'INV-LEGACY-001')).toBe(true);

    // 4. Verify explicit re-backfill never overwrites an active PUBLISHING claim
    const claimToken = await repo.claimScheduledPost('pln-legacy-due', 120);
    expect(claimToken).toBeTruthy();
    await repo.backfillDerivedIndexes();
    const rowAfter = sqlite
      .prepare('SELECT status, claim_token FROM scheduled_posts WHERE post_id = ?')
      .get('pln-legacy-due') as { status: string; claim_token: string };
    expect(rowAfter.status).toBe('PUBLISHING');
    expect(rowAfter.claim_token).toBe(claimToken);
  });

  it('Re-audit #2 (#33): preserves every invoice during concurrent paid order fulfillments for different users', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const userA = await registerUser(app, 'buyer-a@beeloft.id', 'Buyer A');
    const userB = await registerUser(app, 'buyer-b@beeloft.id', 'Buyer B');
    const nowIso = new Date().toISOString();

    const orderA: PaymentOrderRow = {
      orderId: 'BM-CONC-A',
      userId: userA.userId,
      plan: 'STARTER',
      amountIdr: 299000,
      amountUsd: 19,
      provider: 'stripe',
      providerRef: 'cs_a',
      checkoutUrl: 'https://checkout.stripe.com/a',
      status: 'PENDING',
      couponCode: null,
      createdAt: nowIso,
      paidAt: null
    };
    const orderB: PaymentOrderRow = {
      orderId: 'BM-CONC-B',
      userId: userB.userId,
      plan: 'ADVANCED',
      amountIdr: 799000,
      amountUsd: 49,
      provider: 'stripe',
      providerRef: 'cs_b',
      checkoutUrl: 'https://checkout.stripe.com/b',
      status: 'PENDING',
      couponCode: null,
      createdAt: nowIso,
      paidAt: null
    };

    await repo.savePaymentOrder(orderA);
    await repo.savePaymentOrder(orderB);

    const [resA, resB] = await Promise.all([
      fulfillPaidOrder(repo, orderA),
      fulfillPaidOrder(repo, orderB)
    ]);
    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);

    expect((await repo.getPaymentOrder('BM-CONC-A'))?.status).toBe('PAID');
    expect((await repo.getPaymentOrder('BM-CONC-B'))?.status).toBe('PAID');
    expect((await repo.getUserById(userA.userId))?.plan).toBe('STARTER');
    expect((await repo.getUserById(userB.userId))?.plan).toBe('ADVANCED');

    const invoices = await repo.listInvoices();
    expect(invoices.filter((i) => i.id === 'INV-BM-CONC-A')).toHaveLength(1);
    expect(invoices.filter((i) => i.id === 'INV-BM-CONC-B')).toHaveLength(1);

    const invoicePage = await repo.listInvoicesPage({ limit: 50, offset: 0 });
    expect(invoicePage.items.some((i) => i.id === 'INV-BM-CONC-A')).toBe(true);
    expect(invoicePage.items.some((i) => i.id === 'INV-BM-CONC-B')).toBe(true);

    await app.close();
  });

  it('Re-audit #3 (#34): skips already-published destinations on partial retry and locks manual retries', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'retry-owner@beeloft.id', 'Retry Owner');
    // Connect twitter ONLY initially; facebook is missing
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_write_tok',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw-1',
      accountHandle: '@retry_tw',
      updatedAt: new Date().toISOString()
    });

    let twitterCalls = 0;
    let facebookCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('api.twitter.com/2/tweets')) {
        twitterCalls += 1;
        return new Response(JSON.stringify({ data: { id: `tw_${twitterCalls}` } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('graph.facebook.com')) {
        facebookCalls += 1;
        return new Response(JSON.stringify({ id: `fb_${facebookCalls}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: pastIso,
        text: 'Cross-post idempotency test',
        networks: ['twitter', 'facebook']
      }
    });
    expect(createRes.statusCode).toBe(200);
    const postId = String(createRes.json().data.id);

    // 1. First cron run -> twitter succeeds, facebook fails -> post is FAILED with twitter receipt preserved
    const firstRun = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    expect(firstRun.failedCount).toBe(1);
    expect(twitterCalls).toBe(1);
    expect(facebookCalls).toBe(0);

    // 2. Connect facebook and manually retry via PATCH -> twitter MUST NOT be sent again!
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'facebook',
      accessToken: 'fb_page_tok',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'page-99',
      accountHandle: '@retry_fb',
      updatedAt: new Date().toISOString()
    });

    const manualRetry = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PUBLISHED' }
    });
    expect(manualRetry.statusCode).toBe(200);
    const retriedPost = manualRetry.json().data;
    expect(retriedPost.status).toBe('PUBLISHED');
    expect(twitterCalls).toBe(1);
    expect(facebookCalls).toBe(1);
    expect(retriedPost.deliveryResults).toHaveLength(2);
    expect(retriedPost.deliveryResults.find((r: { network: string }) => r.network === 'twitter')?.providerPostId).toBe(
      'tw_1'
    );
    expect(retriedPost.deliveryResults.find((r: { network: string }) => r.network === 'facebook')?.providerPostId).toBe(
      'fb_1'
    );

    // 3. Verify manual retry lock blocks overlapping publish on a FAILED post with 409
    const createFail = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
        text: 'Manual claim lock test',
        networks: ['twitter'],
        status: 'DRAFT'
      }
    });
    const draftId = String(createFail.json().data.id);
    const heldClaim = await repo.claimManualPostPublish({
      postId: draftId,
      userId: owner.userId,
      blogId: owner.blogId,
      scheduledAt: new Date().toISOString()
    });
    expect(heldClaim).toBeTruthy();

    const conflictRetry = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${draftId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PUBLISHED' }
    });
    expect(conflictRetry.statusCode).toBe(409);

    await app.close();
  });

  it('Re-audit #4 & #5 (#35-#36): revokes pending invites, revokes memberships after email change, and requires mailbox confirmation for new invitees', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const sentEmails: Array<{ to: string; subject: string; text: string }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('api.resend.com/emails')) {
        const body = JSON.parse(String(init?.body || '{}')) as {
          to: string[];
          subject: string;
          text: string;
        };
        sentEmails.push({
          to: Array.isArray(body.to) ? body.to[0] : String(body.to),
          subject: body.subject,
          text: body.text
        });
        return new Response(JSON.stringify({ id: 'email_ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const app = await buildApp(repo, {
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM: 'no-reply@beeloftmetric.biz.id'
    });
    const owner = await registerUser(app, 'agency-owner@beeloft.id', 'Agency Owner');

    // 1. Pending invitation revoked when roster member is deleted
    const invPendingRes = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: owner.cookie },
      payload: {
        name: 'Pending Member',
        email: 'pending-revoke@beeloft.id',
        role: 'EDITOR',
        assignedBrands: [owner.blogId]
      }
    });
    expect(invPendingRes.statusCode).toBe(200);
    const pendingMemberId = String(invPendingRes.json().data.id);
    const pendingToken = lastInviteToken();

    const delPending = await app.inject({
      method: 'DELETE',
      url: `/api/v2/user-management/${pendingMemberId}`,
      headers: { cookie: owner.cookie }
    });
    expect(delPending.statusCode).toBe(200);
    expect((await repo.getInvitation(pendingToken))?.status).toBe('REVOKED');

    const acceptRevoked = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: pendingToken, password: 'Password123!' }
    });
    expect(acceptRevoked.statusCode).toBe(400);

    // 2. New invitee acceptance creates UNVERIFIED account and sends mailbox-only verification email
    sentEmails.length = 0;
    const invNewRes = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: owner.cookie },
      payload: {
        name: 'Fresh Editor',
        email: 'fresh-editor@beeloft.id',
        role: 'EDITOR',
        assignedBrands: [owner.blogId]
      }
    });
    expect(invNewRes.statusCode).toBe(200);
    const freshMemberId = String(invNewRes.json().data.id);
    const freshToken = lastInviteToken();

    // Simulate transient grantBrandMembershipsAndMarkAccepted failure once so we verify accept-after-provision retryability
    const origGrant = repo.grantBrandMembershipsAndMarkAccepted.bind(repo);
    let failGrantOnce = true;
    vi.spyOn(repo, 'grantBrandMembershipsAndMarkAccepted').mockImplementation(async (token, rows) => {
      if (failGrantOnce) {
        failGrantOnce = false;
        throw new Error('Transient membership DB failure');
      }
      return origGrant(token, rows);
    });
    const failedAccept = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: freshToken, password: 'Password123!' }
    });
    expect(failedAccept.statusCode).toBe(500);
    expect((await repo.getInvitation(freshToken))?.status).toBe('PENDING');

    // Retry succeeds now
    const acceptNew = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: freshToken, password: 'Password123!' }
    });
    expect(acceptNew.statusCode).toBe(200);
    const acceptBody = acceptNew.json();
    expect(acceptBody.emailVerified).toBe(false);
    expect(acceptBody.verificationToken).toBeUndefined();
    const collabCookie = extractCookie(acceptNew.headers['set-cookie']);

    const collabRow = (await repo.getUserByEmail('fresh-editor@beeloft.id'))!;
    expect(collabRow.emailVerified).toBe(false);
    expect(collabRow.verificationToken).toBeTruthy();
    const verifyEmailMsg = sentEmails.find(
      (m) => m.to === 'fresh-editor@beeloft.id' && m.text.includes('/activate-user?token=')
    );
    expect(verifyEmailMsg).toBeTruthy();
    const tokenMatch = verifyEmailMsg!.text.match(/\/activate-user\?token=([^\s]+)/);
    expect(tokenMatch?.[1]).toBeTruthy();
    const emailedVerifyToken = decodeURIComponent(tokenMatch![1]);
    // Emailed token must be a redeemable raw token (never the stored sha256 hash)
    expect(emailedVerifyToken).not.toMatch(/^sha256:/);
    const redeemRetryVerify = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/verify-email',
      payload: { token: emailedVerifyToken }
    });
    expect(redeemRetryVerify.statusCode).toBe(200);
    expect((await repo.getUserByEmail('fresh-editor@beeloft.id'))!.emailVerified).toBe(true);

    // 3. Collaborator changes email, then owner removes collaborator -> membership MUST be revoked!
    const changeEmailRes = await app.inject({
      method: 'PATCH',
      url: '/api/v2/settings/users/profile',
      headers: { cookie: collabCookie },
      payload: {
        email: 'renamed-editor@beeloft.id',
        currentPassword: 'Password123!'
      }
    });
    expect(changeEmailRes.statusCode).toBe(200);

    // Collaborator still has access before removal
    const beforeRemove = await app.inject({
      method: 'GET',
      url: `/api/v2/planner/posts?blogId=${owner.blogId}`,
      headers: { cookie: collabCookie }
    });
    expect(beforeRemove.statusCode).toBe(200);

    // Owner removes collaborator from roster (stored email in roster was original email, but collaboratorUserId matches!)
    const removeCollab = await app.inject({
      method: 'DELETE',
      url: `/api/v2/user-management/${freshMemberId}`,
      headers: { cookie: owner.cookie }
    });
    expect(removeCollab.statusCode).toBe(200);

    expect(await repo.listBrandMembershipsForUser(collabRow.userId)).toHaveLength(0);
    const afterRemove = await app.inject({
      method: 'GET',
      url: `/api/v2/planner/posts?blogId=${owner.blogId}`,
      headers: { cookie: collabCookie }
    });
    expect(afterRemove.statusCode).toBe(404);

    await app.close();
  });

  it('Re-audit #6 & #7 (#37-#38): addresses DM replies by recipient.id, private comment replies by comment_id, and recovers from transient webhook write failures', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const secret = 'meta_test_secret';
    const app = await buildApp(repo, { META_APP_SECRET: secret });

    const owner = await registerUser(app, 'inbox-owner@beeloft.id', 'Inbox Owner');
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'igdirect:IG_TOKEN_LIVE',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'ig_biz_100',
      accountHandle: '@inbox_ig',
      updatedAt: new Date().toISOString()
    });
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'facebook',
      accessToken: 'FB_PAGE_TOKEN_LIVE',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'fb_page_200',
      accountHandle: '@inbox_fb',
      updatedAt: new Date().toISOString()
    });

    const outboundCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      outboundCalls.push({
        url: String(input),
        body: JSON.parse(String(init?.body || '{}')) as Record<string, unknown>
      });
      return new Response(JSON.stringify({ id: 'out_msg_1', message_id: 'mid_out_1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    // 1. Instagram DM webhook with simulated transient failure on first saveUser -> redelivery recovers!
    const igDmPayload = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_100',
          messaging: [
            {
              sender: { id: 'ig_dm_sender_77' },
              message: { mid: 'mid_ig_dm_1', text: 'Halo admin, berapa harga paket?' }
            }
          ]
        }
      ]
    });
    const igDmSig = `sha256=${await hmacSha256Hex(secret, igDmPayload)}`;

    const origSaveUser = repo.saveUser.bind(repo);
    let failSaveOnce = true;
    vi.spyOn(repo, 'saveUser').mockImplementation(async (u) => {
      if (failSaveOnce) {
        failSaveOnce = false;
        throw new Error('Transient D1 write timeout');
      }
      return origSaveUser(u);
    });

    const firstAttempt = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': igDmSig },
      payload: igDmPayload
    });
    expect(firstAttempt.statusCode).toBe(500);

    // Redelivery MUST succeed instead of skipping!
    const redelivery = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': igDmSig },
      payload: igDmPayload
    });
    expect(redelivery.statusCode).toBe(200);
    expect(redelivery.json().processedEvents).toBe(1);
    const igDmThreadId = String(redelivery.json().threadId);

    // Third delivery IS deduplicated
    const thirdDelivery = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': igDmSig },
      payload: igDmPayload
    });
    expect(thirdDelivery.statusCode).toBe(200);
    expect(thirdDelivery.json().deduplicatedEvents).toBe(1);

    // Operator replies to IG DM -> MUST send { recipient: { id: 'ig_dm_sender_77' } }, NOT comment_id!
    outboundCalls.length = 0;
    const igReply = await app.inject({
      method: 'POST',
      url: `/api/v2/inbox/threads/${igDmThreadId}/messages`,
      headers: { cookie: owner.cookie },
      payload: { text: 'Halo! Paket Starter mulai $19/bulan.' }
    });
    expect(igReply.statusCode).toBe(200);
    expect(outboundCalls).toHaveLength(1);
    expect(outboundCalls[0].body.recipient).toEqual({ id: 'ig_dm_sender_77' });

    // 2. Facebook DM webhook + manual reply -> MUST send { recipient: { id: 'fb_dm_sender_88' } }
    const fbDmPayload = JSON.stringify({
      object: 'page',
      entry: [
        {
          id: 'fb_page_200',
          messaging: [
            {
              sender: { id: 'fb_dm_sender_88' },
              message: { mid: 'mid_fb_dm_1', text: 'Apakah support agency?' }
            }
          ]
        }
      ]
    });
    const fbDmSig = `sha256=${await hmacSha256Hex(secret, fbDmPayload)}`;
    const fbWh = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/facebook',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': fbDmSig },
      payload: fbDmPayload
    });
    expect(fbWh.statusCode).toBe(200);
    const fbDmThreadId = String(fbWh.json().threadId);

    outboundCalls.length = 0;
    const fbReply = await app.inject({
      method: 'POST',
      url: `/api/v2/inbox/threads/${fbDmThreadId}/messages`,
      headers: { cookie: owner.cookie },
      payload: { text: 'Ya, mendukung multi-brand agency.' }
    });
    expect(fbReply.statusCode).toBe(200);
    expect(outboundCalls).toHaveLength(1);
    expect(outboundCalls[0].body.recipient).toEqual({ id: 'fb_dm_sender_88' });

    // 3. Instagram Comment webhook with active flow -> private reply MUST use { comment_id: 'ig_cmt_99' }
    await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        name: 'Promo DM Flow',
        network: 'instagram',
        commentTrigger: 'withKeywords',
        keywords: ['PROMO'],
        dmText: 'Cek promo di sini'
      }
    });
    outboundCalls.length = 0;
    const igCommentPayload = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_100',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'ig_cmt_99',
                text: 'Mau PROMO dong',
                from: { id: 'ig_commenter_55', username: 'commenter55' }
              }
            }
          ]
        }
      ]
    });
    const igCmtSig = `sha256=${await hmacSha256Hex(secret, igCommentPayload)}`;
    const cmtWh = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': igCmtSig },
      payload: igCommentPayload
    });
    expect(cmtWh.statusCode).toBe(200);
    expect(outboundCalls).toHaveLength(1);
    expect(outboundCalls[0].body.recipient).toEqual({ comment_id: 'ig_cmt_99' });

    await app.close();
  });

  it('Re-audit #8 (#39): sanitizes historical account-action URLs on analytics reads and invalidates exposed tokens during scrub', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'hist-tel@beeloft.id', 'Hist Tel');
    const nowIso = new Date().toISOString();

    // Seed active tokens + historical unsanitized telemetry rows directly in D1 and legacy workspace snapshot
    const leakedVerifyToken = 'vrf_leaked_in_hist_123';
    const leakedResetToken = 'rst_leaked_in_hist_456';
    const leakedInviteToken = 'inv_leaked_in_hist_789';

    sqlite
      .prepare('UPDATE users SET verification_token = ? WHERE user_id = ?')
      .run(leakedVerifyToken, owner.userId);
    await repo.createPasswordReset({
      tokenHash: await sha256Hex(leakedResetToken),
      userId: owner.userId,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      used: false,
      createdAt: nowIso
    });
    await repo.createInvitation({
      token: leakedInviteToken,
      ownerUserId: owner.userId,
      email: 'leaked-inv@beeloft.id',
      name: 'Leaked Inv',
      role: 'EDITOR',
      kind: 'team',
      assignedBrands: [owner.blogId],
      status: 'PENDING',
      createdAt: nowIso
    });

    sqlite
      .prepare(
        `INSERT INTO web_events (id, blog_id, visitor_id, session_id, event_type, path, event_name, utm_source, utm_medium, referrer, country_code, country_name, created_at)
         VALUES ('wev_hist_1', ?, 'vis_hist_1', 'ses_hist_1', 'pageview', ?, 'page_view', NULL, NULL, ?, 'ID', 'Indonesia', ?)`
      )
      .run(
        owner.blogId,
        `/new-password?token=${leakedResetToken}`,
        `https://beeloftmetric.biz.id/activate-user?token=${leakedVerifyToken}`,
        nowIso
      );

    const userRow = (await repo.getUserById(owner.userId))!;
    userRow.workspace.attributionEvents.push({
      id: 'att_hist_legacy',
      visitorId: 'vis_hist_1',
      sessionId: 'ses_hist_1',
      type: 'event',
      path: `/activate-collaborator?token=${leakedInviteToken}`,
      eventName: 'legacy_click',
      utmSource: null,
      utmMedium: null,
      referral: `https://beeloftmetric.biz.id/verify-email?token=${leakedVerifyToken}`,
      timestamp: nowIso
    });
    await repo.saveUser(userRow);

    // 1. Even BEFORE explicit scrub, both read endpoints MUST redact sensitive paths and referrers
    const apvidRes = await app.inject({
      method: 'GET',
      url: '/s/apvid/vis_hist_1',
      headers: { cookie: owner.cookie }
    });
    expect(apvidRes.statusCode).toBe(200);
    expect(JSON.stringify(apvidRes.json())).not.toContain(leakedResetToken);
    expect(JSON.stringify(apvidRes.json())).not.toContain(leakedVerifyToken);
    expect(apvidRes.json().events[0].path).toBe('/auth/redacted');

    const recentRes = await app.inject({
      method: 'GET',
      url: '/api/v2/attribution/recent',
      headers: { cookie: owner.cookie }
    });
    expect(recentRes.statusCode).toBe(200);
    const recentStr = JSON.stringify(recentRes.json());
    expect(recentStr).not.toContain(leakedResetToken);
    expect(recentStr).not.toContain(leakedVerifyToken);
    expect(recentStr).not.toContain(leakedInviteToken);

    // 2. Historical scrub cleans DB rows and invalidates all 3 exposed tokens
    const scrub = await repo.scrubHistoricalTelemetry();
    expect(scrub.scrubbedWebEvents).toBeGreaterThanOrEqual(1);
    expect(scrub.scrubbedWorkspaces).toBeGreaterThanOrEqual(1);
    expect(scrub.invalidatedTokens).toBe(3);

    expect((await repo.getUserById(owner.userId))?.verificationToken).toBeNull();
    expect((await repo.getPasswordReset(await sha256Hex(leakedResetToken)))?.used).toBe(true);
    expect((await repo.getInvitation(leakedInviteToken))?.status).toBe('REVOKED');

    await app.close();
  });

  it('Re-audit #9 (#40): blocks direct PUBLISHED status on create and validates destination media/firstComment capabilities before dispatch', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'planner-cap@beeloft.id', 'Planner Cap');
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_tok_cap',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw-cap',
      accountHandle: '@cap_tw',
      updatedAt: new Date().toISOString()
    });

    // 1. Direct status: PUBLISHED on create MUST be rejected with 400
    const forgedPub = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: new Date().toISOString(),
        text: 'Forged published post',
        networks: ['twitter'],
        status: 'PUBLISHED'
      }
    });
    expect(forgedPub.statusCode).toBe(400);

    // 2. Destination capability validation stops Twitter from silently dropping media or firstComment
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 'tw_clean_1' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    const userRow = (await repo.getUserById(owner.userId))!;
    const badPost = {
      id: 'pln-cap-bad',
      blogId: owner.blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Post with media and first comment targeting text-only Twitter',
      firstComment: 'Link in bio!',
      media: [{ url: 'https://beeloftmetric.biz.id/media/pic.png', type: 'IMAGE' as const }],
      networks: ['twitter' as const],
      status: 'SCHEDULED' as const,
      notes: ''
    };
    const badRes = await publishPostToConnectedNetworks({
      repo,
      workspace: userRow.workspace,
      post: badPost
    });
    expect(badRes.allSucceeded).toBe(false);
    expect(badPost.status).toBe('FAILED');
    expect(badRes.deliveryResults[0].status).toBe('UNSUPPORTED');
    expect(badRes.deliveryResults[0].unsupportedParts).toEqual(['image', 'firstComment']);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3. Valid text-only post for Twitter succeeds and records acceptedParts + providerPostId
    const okPost = {
      id: 'pln-cap-ok',
      blogId: owner.blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Text-only tweet',
      firstComment: '',
      media: [],
      networks: ['twitter' as const],
      status: 'SCHEDULED' as const,
      notes: ''
    };
    const okRes = await publishPostToConnectedNetworks({
      repo,
      workspace: userRow.workspace,
      post: okPost
    });
    expect(okRes.allSucceeded).toBe(true);
    expect(okRes.deliveryResults[0].providerPostId).toBe('tw_clean_1');
    expect(okRes.deliveryResults[0].acceptedParts).toEqual(['text']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await app.close();
  });
});
