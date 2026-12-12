import { mockPublicHttps } from './mockPublicHttps.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { hmacSha256Hex } from '../security/crypto.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { lastInviteToken } from './inviteTokenHelper.js';

const ROOT_DIR = process.cwd();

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

describe('Audit 3 Medium Findings (#58-#66 / Audit #11-#19)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Audit3 #11 (#58): browser planner sends raw local time to DST validator and shifts forward only on explicit confirmation', async () => {
    const plannerSource = await fs.readFile(
      path.join(ROOT_DIR, 'src/views/app/PlannerView.vue'),
      'utf8'
    );
    // PlannerView must NOT pre-convert scheduledAt with zonedLocalToUtcIso before POST
    expect(plannerSource).not.toContain('zonedLocalToUtcIso(postForm.value.scheduledAt');
    expect(plannerSource).toContain('NONEXISTENT_DST_TIME');
    expect(plannerSource).toContain('shift-forward');
    expect(plannerSource).toContain('confirmDstShift');

    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'dst-owner@beeloft.id', 'DST Owner');

    // Set brand timezone to America/New_York
    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.brands[0].timezone = 'America/New_York';
    await repo.saveUser(row);

    // 2026-03-08 02:30 does not exist in America/New_York (spring-forward gap 02:00 -> 03:00 EDT)
    const rejected = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: '2026-03-08T02:30',
        text: 'Spring forward test post',
        networks: ['twitter']
      }
    });
    expect(rejected.statusCode).toBe(400);
    const rejBody = rejected.json();
    expect(rejBody.code).toBe('NONEXISTENT_DST_TIME');
    expect(rejBody.suggestedLocalTime).toBe('2026-03-08T03:30');
    expect(rejBody.suggestedUtcIso).toBe('2026-03-08T07:30:00.000Z');

    // Explicit shift-forward schedules at 03:30 EDT (07:30Z), NEVER earlier (01:30 EST / 06:30Z)
    const shifted = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: '2026-03-08T02:30',
        dstGapPolicy: 'shift-forward',
        text: 'Spring forward confirmed shift',
        networks: ['twitter']
      }
    });
    expect(shifted.statusCode).toBe(200);
    expect(shifted.json().data.scheduledAt).toBe('2026-03-08T07:30:00.000Z');

    await app.close();
  });

  it('Audit3 #12 (#59): assigned CLIENT_REVIEWER sees task in filter=received, can approve it, and remains blocked from other edits', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'rev-owner@beeloft.id', 'Agency Owner');
    const reviewer = await registerUser(app, 'client-rev@beeloft.id', 'Client Reviewer');

    // Invite client as CLIENT_REVIEWER on owner's brand
    const inv = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: owner.cookie },
      payload: {
        name: 'Client Reviewer',
        email: 'client-rev@beeloft.id',
        role: 'CLIENT_REVIEWER',
        kind: 'client',
        assignedBrands: [owner.blogId]
      }
    });
    expect(inv.statusCode).toBe(200);
    const token = lastInviteToken();

    const accept = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      headers: { cookie: reviewer.cookie },
      payload: { token, password: 'Password123!' }
    });
    expect(accept.statusCode).toBe(200);

    // Owner creates DRAFT post + approval task assigned to client-rev@beeloft.id
    const postRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: '2027-02-15T10:00:00.000Z',
        text: 'Client approval post copy',
        networks: ['linkedin'],
        status: 'DRAFT'
      }
    });
    expect(postRes.statusCode).toBe(200);
    const postId = String(postRes.json().data.id);

    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId,
        postText: 'Client approval post copy',
        network: 'linkedin',
        scheduledAt: '2027-02-15T10:00:00.000Z',
        assigneeEmail: 'client-rev@beeloft.id'
      }
    });
    expect(taskRes.statusCode).toBe(200);
    const taskId = String(taskRes.json().data.id);

    // 1. CLIENT_REVIEWER sees the task in filter=received with direction='received'
    const receivedRes = await app.inject({
      method: 'GET',
      url: `/api/v2/tasks?blogId=${owner.blogId}&filter=received`,
      headers: { cookie: reviewer.cookie }
    });
    expect(receivedRes.statusCode).toBe(200);
    expect(receivedRes.json().data).toHaveLength(1);
    expect(receivedRes.json().data[0].id).toBe(taskId);
    expect(receivedRes.json().data[0].direction).toBe('received');

    // 2. Owner sees it in filter=sent with direction='sent'
    const sentRes = await app.inject({
      method: 'GET',
      url: `/api/v2/tasks?blogId=${owner.blogId}&filter=sent`,
      headers: { cookie: owner.cookie }
    });
    expect(sentRes.statusCode).toBe(200);
    expect(sentRes.json().data).toHaveLength(1);
    expect(sentRes.json().data[0].direction).toBe('sent');

    // 3. CLIENT_REVIEWER can approve their assigned task -> linked DRAFT post becomes SCHEDULED
    const approveRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: { cookie: reviewer.cookie },
      payload: { status: 'APPROVED', reviewerNote: 'Looks great!' }
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().data.status).toBe('APPROVED');
    const updatedOwner = (await repo.getUserById(owner.userId))!;
    expect(updatedOwner.workspace.plannerPosts.find((p) => p.id === postId)?.status).toBe('SCHEDULED');

    // 4. CLIENT_REVIEWER is STILL blocked from general workspace edits AND tasks assigned to someone else
    const ownerForSecondRev = (await repo.getUserById(owner.userId))!;
    ownerForSecondRev.workspace.teamMembers.push({
      id: 'mem-other-reviewer',
      name: 'Second Reviewer',
      email: 'someone-else@beeloft.id',
      role: 'CLIENT_REVIEWER',
      kind: 'client',
      assignedBrands: [owner.blogId],
      status: 'ACTIVE'
    });
    await repo.saveUser(ownerForSecondRev);

    const otherTaskRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postText: 'Task for another reviewer',
        network: 'linkedin',
        assigneeEmail: 'someone-else@beeloft.id'
      }
    });
    const otherTaskId = String(otherTaskRes.json().data.id);
    const forbiddenTaskPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${otherTaskId}`,
      headers: { cookie: reviewer.cookie },
      payload: { status: 'APPROVED' }
    });
    expect(forbiddenTaskPatch.statusCode).toBe(403);

    const forbiddenPostCreate = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: reviewer.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: '2027-02-20T10:00:00.000Z',
        text: 'Unauthorized write',
        networks: ['linkedin']
      }
    });
    expect(forbiddenPostCreate.statusCode).toBe(403);

    await app.close();
  });

  it('Audit3 #13 (#60): org custom mail relay handles test-mail, real team invitations, and real approval notifications', async () => {
    mockPublicHttps();
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    // Intentionally configure ZERO global RESEND/MAILCHANNELS/SMTP_RELAY_URL env vars!
    const app = await buildApp(repo, {});
    const owner = await registerUser(app, 'relay-owner@beeloft.id', 'Relay Agency');

    const saveRelay = await app.inject({
      method: 'PUT',
      url: '/api/v2/agency-CK/default/smtp-configuration',
      headers: { cookie: owner.cookie },
      payload: {
        smtpHost: 'https://relay.agency-mail.example/v1/send',
        senderEmail: 'ops@agency-mail.example'
      }
    });
    expect(saveRelay.statusCode).toBe(200);

    const relayPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      relayPayloads.push({ url, body });
      return new Response(JSON.stringify({ id: 'relay-ok' }), { status: 200 });
    });

    // 1. Test mail uses org relay (requires verified email and sends to own verified address per SEC-15)
    const ownerForVerify = (await repo.getUserById(owner.userId))!;
    ownerForVerify.emailVerified = true;
    ownerForVerify.workspace.user.emailVerified = true;
    await repo.saveUser(ownerForVerify);
    const testMail = await app.inject({
      method: 'POST',
      url: '/api/v2/agency-CK/default/test-mail',
      headers: { cookie: owner.cookie },
      payload: {}
    });
    expect(testMail.statusCode).toBe(200);
    expect(testMail.json().data.delivered).toBe(true);

    // 2. Team invitation uses org relay
    const inviteRes = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: owner.cookie },
      payload: {
        name: 'New Editor',
        email: 'editor@agency-mail.example',
        role: 'EDITOR',
        assignedBrands: [owner.blogId]
      }
    });
    expect(inviteRes.statusCode).toBe(200);
    expect(inviteRes.json().emailDelivered).toBe(true);

    // 3. Task approval notification uses org relay (to active brand roster reviewer)
    const relayOwnerRow = (await repo.getUserById(owner.userId))!;
    relayOwnerRow.workspace.teamMembers.push({
      id: 'mem-relay-approver',
      name: 'Agency Approver',
      email: 'approver@agency-mail.example',
      role: 'CLIENT_REVIEWER',
      kind: 'client',
      assignedBrands: [owner.blogId],
      status: 'ACTIVE'
    });
    await repo.saveUser(relayOwnerRow);

    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postText: 'Approve Q4 campaign',
        network: 'instagram',
        assigneeEmail: 'approver@agency-mail.example'
      }
    });
    expect(taskRes.statusCode).toBe(200);
    expect(taskRes.json().emailDelivered).toBe(true);

    expect(relayPayloads).toHaveLength(3);
    expect(relayPayloads.every((p) => p.url === 'https://relay.agency-mail.example/v1/send')).toBe(
      true
    );
    expect(relayPayloads.map((p) => p.body.to)).toEqual([
      'relay-owner@beeloft.id',
      'editor@agency-mail.example',
      'approver@agency-mail.example'
    ]);
    expect(relayPayloads.every((p) => String(p.body.from).includes('ops@agency-mail.example'))).toBe(
      true
    );

    await app.close();
  });

  it('Audit3 #14 (#61): paginates >200 backoffice invoices cleanly and performs zero invoice inserts on unrelated settings saves', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const admin = await registerUser(app, 'bo-admin@beeloft.id', 'Backoffice Admin');
    const adminRow = (await repo.getUserById(admin.userId))!;
    adminRow.role = 'ADMIN';
    await repo.saveUser(adminRow);

    // Seed 207 invoices
    for (let i = 1; i <= 207; i += 1) {
      await repo.recordInvoice({
        id: `INV-PAGE-${String(i).padStart(3, '0')}`,
        orderId: `ORD-${i}`,
        userId: admin.userId,
        date: '2026-12-01',
        customerEmail: `buyer${i}@beeloft.id`,
        plan: 'STARTER',
        amountUsd: 18,
        status: 'PAID',
        createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString()
      });
    }

    // 1. Overview returns first 50 + pagination metadata with total = 207
    const ovRes = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/overview',
      headers: { cookie: admin.cookie }
    });
    expect(ovRes.statusCode).toBe(200);
    const ov = ovRes.json().data;
    expect(ov.invoices).toHaveLength(50);
    expect(ov.invoicesPagination).toEqual({
      total: 207,
      limit: 50,
      offset: 0,
      hasMore: true
    });

    // 2. Paginated invoices endpoint reaches records 201..207 cleanly!
    const lastPageRes = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/invoices?limit=50&offset=200',
      headers: { cookie: admin.cookie }
    });
    expect(lastPageRes.statusCode).toBe(200);
    const lastPage = lastPageRes.json().data;
    expect(lastPage.total).toBe(207);
    expect(lastPage.items).toHaveLength(7);
    expect(lastPage.hasMore).toBe(false);

    // 3. Unrelated settings save MUST NOT execute any INSERT INTO invoices statements
    const invoiceInserts: string[] = [];
    const origPrepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      if (/insert\s+.*into\s+invoices/i.test(sql)) {
        invoiceInserts.push(sql);
      }
      return origPrepare(sql);
    });

    const toggleRes = await app.inject({
      method: 'PATCH',
      url: '/api/v2/backoffice/feature-flags/ENABLE_STUDIO',
      headers: { cookie: admin.cookie }
    });
    expect(toggleRes.statusCode).toBe(200);
    expect(invoiceInserts).toHaveLength(0);

    await app.close();
  });

  it('Audit3 #15 (#62): enforces monthly post quota by target scheduled month, excludes DRAFTs, and enforces on reschedule and AutoList enqueue', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'quota-user@beeloft.id', 'Quota User');
    // Put owner on FREE plan (50 posts/month limit) and fill 2026-12 with 50 SCHEDULED + 3 DRAFT posts
    const userRow = (await repo.getUserById(owner.userId))!;
    userRow.plan = 'FREE';
    userRow.workspace.user.plan = 'FREE';
    for (let i = 1; i <= 50; i += 1) {
      userRow.workspace.plannerPosts.push({
        id: `pln-dec-${i}`,
        blogId: owner.blogId,
        scheduledAt: `2026-12-${String((i % 28) + 1).padStart(2, '0')}T10:00:00.000Z`,
        text: `Dec scheduled ${i}`,
        firstComment: '',
        media: [],
        networks: ['twitter'],
        status: 'SCHEDULED',
        notes: ''
      });
    }
    await repo.saveUser(userRow);

    // 1. 51st SCHEDULED post in 2026-12 -> BLOCKED (403)
    const blockedDec = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: '2026-12-29T10:00:00.000Z',
        text: '51st Dec post',
        networks: ['twitter'],
        status: 'SCHEDULED'
      }
    });
    expect(blockedDec.statusCode).toBe(403);

    // 2. DRAFT post in full 2026-12 -> ALLOWED (200), drafts do not consume quota
    const draftDec = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: '2026-12-29T12:00:00.000Z',
        text: 'Dec draft idea',
        networks: ['twitter'],
        status: 'DRAFT'
      }
    });
    expect(draftDec.statusCode).toBe(200);
    const decDraftId = String(draftDec.json().data.id);

    // 3. Promoting that 2026-12 DRAFT -> SCHEDULED via PATCH -> BLOCKED (403)
    const promoteBlocked = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${decDraftId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'SCHEDULED' }
    });
    expect(promoteBlocked.statusCode).toBe(403);

    // 4. SCHEDULED post in NEXT month (2027-01) -> ALLOWED (200), uses target month not submission month!
    const okJan = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: '2027-01-05T10:00:00.000Z',
        text: 'January scheduled post',
        networks: ['twitter'],
        status: 'SCHEDULED'
      }
    });
    expect(okJan.statusCode).toBe(200);
    const janPostId = String(okJan.json().data.id);

    // 5. Rescheduling the 2027-01 post back into full 2026-12 -> BLOCKED (403)!
    const rescheduleBlocked = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${janPostId}`,
      headers: { cookie: owner.cookie },
      payload: { scheduledAt: '2026-12-30T10:00:00.000Z' }
    });
    expect(rescheduleBlocked.statusCode).toBe(403);

    // 6. AutoList enqueue in a full current month MUST respect quota and skip enqueueing!
    const currentMonth = new Date().toISOString().slice(0, 7);
    const freshBeforeAl = (await repo.getUserById(owner.userId))!;
    if (currentMonth !== '2026-12') {
      for (let i = 1; i <= 50; i += 1) {
        freshBeforeAl.workspace.plannerPosts.push({
          id: `pln-cur-${i}`,
          blogId: owner.blogId,
          scheduledAt: `${currentMonth}-01T10:00:00.000Z`,
          text: `Current month ${i}`,
          firstComment: '',
          media: [],
          networks: ['twitter'],
          status: 'SCHEDULED',
          notes: ''
        });
      }
    }
    freshBeforeAl.workspace.autolists.push({
      id: 'al-quota-test',
      blogId: owner.blogId,
      name: 'Quota AutoList',
      active: true,
      networks: ['twitter'],
      scheduleRule: 'DAILY',
      postsCount: 1,
      entries: [{ id: 'e1', text: 'Should be skipped by quota' }],
      cursor: 0,
      nextRunAt: new Date(Date.now() - 60_000).toISOString(),
      lastRunAt: null
    });
    await repo.saveUser(freshBeforeAl);

    const schedSummary = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    expect(schedSummary.enqueuedAutoListPosts).toBe(0);
    const afterAl = (await repo.getUserById(owner.userId))!;
    expect(
      afterAl.workspace.notifications.some((n) => n.title.includes('monthly quota reached'))
    ).toBe(true);

    await app.close();
  });

  it('Audit3 #16 (#63): disabling a global feature flag in Backoffice overrides per-user defaults on userstatus and features/check-all', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const admin = await registerUser(app, 'flag-admin@beeloft.id', 'Flag Admin');
    const ordinary = await registerUser(app, 'flag-user@beeloft.id', 'Ordinary User');
    const adminRow = (await repo.getUserById(admin.userId))!;
    adminRow.role = 'ADMIN';
    await repo.saveUser(adminRow);

    // Sanity check: ordinary user starts with ENABLE_STUDIO = true
    const beforeCheck = await app.inject({
      method: 'GET',
      url: '/api/v2/features/check-all',
      headers: { cookie: ordinary.cookie }
    });
    expect(beforeCheck.json().data.ENABLE_STUDIO).toBe(true);

    // Admin toggles ENABLE_STUDIO off globally
    const toggle = await app.inject({
      method: 'PATCH',
      url: '/api/v2/backoffice/feature-flags/ENABLE_STUDIO',
      headers: { cookie: admin.cookie }
    });
    expect(toggle.statusCode).toBe(200);
    expect(toggle.json().data.ENABLE_STUDIO).toBe(false);

    // Ordinary account immediately sees ENABLE_STUDIO: false on BOTH endpoints!
    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: ordinary.cookie }
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().features.ENABLE_STUDIO).toBe(false);
    expect(statusRes.json().features.ENABLE_BACKOFFICE).toBe(false);

    const checkAllRes = await app.inject({
      method: 'GET',
      url: '/api/v2/features/check-all',
      headers: { cookie: ordinary.cookie }
    });
    expect(checkAllRes.statusCode).toBe(200);
    expect(checkAllRes.json().data.ENABLE_STUDIO).toBe(false);
    expect(checkAllRes.json().data.ENABLE_BACKOFFICE).toBe(false);

    await app.close();
  });

  it('Audit3 #17 (#64): chunks large plannerPosts/inboxThreads outside users.workspace_json and bounds D1 media fallback under 2 MB row limit', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'scale-owner@beeloft.id', 'Scale Owner');
    const row = (await repo.getUserById(owner.userId))!;

    // Push >2.2 MB of plannerPosts + inboxThreads into workspace
    const bigText = 'A'.repeat(12_000);
    for (let i = 0; i < 110; i += 1) {
      row.workspace.plannerPosts.push({
        id: `big-post-${i}`,
        blogId: owner.blogId,
        scheduledAt: '2027-06-01T10:00:00.000Z',
        text: `${bigText}-${i}`,
        firstComment: '',
        media: [],
        networks: ['linkedin'],
        status: 'DRAFT',
        notes: ''
      });
    }
    for (let i = 0; i < 110; i += 1) {
      row.workspace.inboxThreads.push({
        id: `big-thr-${i}`,
        blogId: owner.blogId,
        network: 'instagram',
        channelType: 'DM',
        contactName: `Contact ${i}`,
        contactHandle: `@contact${i}`,
        status: 'UNREAD',
        updatedAt: '2026-12-01T00:00:00.000Z',
        messages: [
          {
            id: `big-msg-${i}`,
            sender: 'contact',
            authorName: `Contact ${i}`,
            text: `${bigText}-${i}`,
            sentAt: '2026-12-01T00:00:00.000Z'
          }
        ]
      });
    }

    await repo.saveUser(row);

    // Core users.workspace_json MUST stay small (< 100 KB), while chunks hold the >2.2 MB collections
    const rawWsLen = sqlite
      .prepare('SELECT LENGTH(workspace_json) AS len FROM users WHERE user_id = ?')
      .get(owner.userId) as { len: number };
    expect(rawWsLen.len).toBeLessThan(100_000);

    const chunkStats = sqlite
      .prepare(
        'SELECT COUNT(*) AS cnt, MAX(LENGTH(payload_json)) AS max_len FROM user_collection_chunks WHERE user_id = ?'
      )
      .get(owner.userId) as { cnt: number; max_len: number };
    expect(chunkStats.cnt).toBeGreaterThanOrEqual(4);
    expect(chunkStats.max_len).toBeLessThan(1_000_000);

    // Reload hydrates every single post and inbox thread cleanly!
    const reloaded = (await repo.getUserById(owner.userId))!;
    expect(reloaded.workspace.plannerPosts).toHaveLength(110);
    expect(reloaded.workspace.inboxThreads).toHaveLength(110);
    expect(reloaded.workspace.plannerPosts[109].id).toBe('big-post-109');
    expect(reloaded.workspace.inboxThreads[109].id).toBe('big-thr-109');

    // D1 media fallback rejects 1.5 MiB PNG (~2.0 MB base64 > D1 2 MB limit) cleanly, allows <= 1 MB
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const oversizedPng = Buffer.concat([pngHeader, Buffer.alloc(1_500_000, 0x41)]);
    const overRes = await app.inject({
      method: 'POST',
      url: '/api/v2/media/upload',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        filename: 'oversized.png',
        mimeType: 'image/png',
        dataBase64: oversizedPng.toString('base64')
      }
    });
    expect(overRes.statusCode).toBe(400);
    expect(String(overRes.json().error)).toContain('1 MB');

    const okPng = Buffer.concat([pngHeader, Buffer.alloc(4096, 0x42)]);
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v2/media/upload',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        filename: 'small.png',
        mimeType: 'image/png',
        dataBase64: okPng.toString('base64')
      }
    });
    expect(okRes.statusCode).toBe(200);

    await app.close();
  });

  it('Audit3 #18 (#65): Stripe setup guide documents delayed-settlement events and async_payment_succeeded activates pending checkout', async () => {
    const deployDoc = await fs.readFile(path.join(ROOT_DIR, 'CLOUDFLARE_DEPLOY.md'), 'utf8');
    expect(deployDoc).toContain('checkout.session.completed');
    expect(deployDoc).toContain('checkout.session.async_payment_succeeded');
    expect(deployDoc).toContain('checkout.session.async_payment_failed');
    expect(deployDoc).toContain('APP_ENCRYPTION_KEY_PREVIOUS');

    const stripeSecret = 'whsec_audit3_async_test';
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, {
      STRIPE_SECRET_KEY: 'sk_test_async',
      STRIPE_WEBHOOK_SECRET: stripeSecret
    });
    const buyer = await registerUser(app, 'sepa-buyer@beeloft.id', 'SEPA Buyer');

    const orderId = 'BM-ASYNC-901';
    await repo.savePaymentOrder({
      orderId,
      userId: buyer.userId,
      plan: 'ADVANCED',
      amountIdr: 580000,
      amountUsd: 39,
      provider: 'stripe',
      providerRef: 'cs_async_901',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_async_901',
      status: 'PENDING',
      couponCode: null,
      createdAt: new Date().toISOString(),
      paidAt: null
    });

    const signStripe = async (raw: string) => {
      const ts = Math.floor(Date.now() / 1000);
      const sig = await hmacSha256Hex(stripeSecret, `${ts}.${raw}`);
      return `t=${ts},v1=${sig}`;
    };

    // 1. checkout.session.completed with payment_status: 'unpaid' MUST NOT activate yet
    const unpaidRaw = JSON.stringify({
      id: 'evt_unpaid_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_async_901',
          payment_status: 'unpaid',
          client_reference_id: orderId,
          metadata: { orderId }
        }
      }
    });
    const r1 = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/billing/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': await signStripe(unpaidRaw)
      },
      payload: unpaidRaw
    });
    expect(r1.statusCode).toBe(200);
    expect((await repo.getPaymentOrder(orderId))?.status).toBe('PENDING');

    // 2. checkout.session.async_payment_succeeded activates plan & creates invoice
    const settledRaw = JSON.stringify({
      id: 'evt_settled_2',
      type: 'checkout.session.async_payment_succeeded',
      data: {
        object: {
          id: 'cs_async_901',
          payment_status: 'paid',
          client_reference_id: orderId,
          metadata: { orderId }
        }
      }
    });
    const r2 = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/billing/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': await signStripe(settledRaw)
      },
      payload: settledRaw
    });
    expect(r2.statusCode).toBe(200);
    expect((await repo.getPaymentOrder(orderId))?.status).toBe('PAID');
    expect((await repo.getUserById(buyer.userId))?.plan).toBe('ADVANCED');

    await app.close();
  });

  it('Audit3 #19 (#66): ProductDemoReel theater dialog moves/traps/restores focus and TeamOrgView table scroll region is keyboard accessible', async () => {
    const reelSource = await fs.readFile(
      path.join(ROOT_DIR, 'src/components/common/motion/ProductDemoReel.vue'),
      'utf8'
    );
    expect(reelSource).toContain('ref="theaterDialogRef"');
    expect(reelSource).toContain('lastTriggerEl');
    expect(reelSource).toContain('getTheaterFocusables');
    expect(reelSource).toContain("event.key === 'Tab'");
    expect(reelSource).toContain('target?.focus()');

    const teamSource = await fs.readFile(
      path.join(ROOT_DIR, 'src/views/app/TeamOrgView.vue'),
      'utf8'
    );
    expect(teamSource).toContain(
      'class="bm-card bm-table-scroll" role="region" aria-label="Workspace team members" tabindex="0"'
    );
  });
});
