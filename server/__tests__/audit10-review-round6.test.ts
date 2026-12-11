import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { computeLegacyPlannerContentRevision, computePlannerContentRevision } from '../services/plannerRevision.js';
import {
  clearPendingNoWriteApprovalRelease,
  getPendingNoWriteApprovalRelease,
  persistPendingNoWriteApprovalRelease
} from '../services/sync/remoteAdCampaigns.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import { NodeFilePlatformRepository } from '../storage/nodeFileRepository.js';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  PlannerPost,
  PlatformRepository,
  ReviewTask
} from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { installVerificationTokenCapture, verifyAndIssueTestApiToken } from './testBrowserApp.js';

installVerificationTokenCapture();

const ORIGIN = 'http://127.0.0.1:4000';
const ENC_KEY = 'audit10_round6_encryption_key_32chars!';

type App = Awaited<ReturnType<typeof buildApp>>;

function browserHeaders(cookie: string): Record<string, string> {
  return { cookie, origin: ORIGIN };
}

async function registerVerifiedUser(app: App, email: string) {
  const password = 'Round6StrongPass1!';
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Round6 User', password }
  });
  expect(reg.statusCode).toBe(200);
  const cookie = extractCookie(reg.headers['set-cookie']);
  const apiToken = await verifyAndIssueTestApiToken({ app, cookie, email, password, origin: ORIGIN });
  return {
    cookie,
    bearer: { authorization: `Bearer ${apiToken}` },
    userId: Number(reg.json().user.userId),
    blogId: Number(reg.json().primaryBlogId),
    email
  };
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
}

function wrapCountingDb(inner: D1DatabaseLike) {
  let totalStatements = 0;
  const wrapStmt = (stmt: D1PreparedStatementLike): D1PreparedStatementLike =>
    ({
      bind(...values: unknown[]) {
        return wrapStmt(stmt.bind(...values));
      },
      async first<T = Record<string, unknown>>() {
        totalStatements += 1;
        return stmt.first<T>();
      },
      async all<T = Record<string, unknown>>() {
        totalStatements += 1;
        return stmt.all<T>();
      },
      async run() {
        totalStatements += 1;
        return stmt.run();
      },
      _inner: stmt
    }) as D1PreparedStatementLike & { _inner: D1PreparedStatementLike };
  const db: D1DatabaseLike = {
    prepare(query: string) {
      return wrapStmt(inner.prepare(query));
    },
    async batch(statements: D1PreparedStatementLike[]) {
      totalStatements += statements.length;
      return inner.batch(
        statements.map((s) => (s as D1PreparedStatementLike & { _inner?: D1PreparedStatementLike })._inner ?? s)
      );
    },
    async exec(query: string) {
      totalStatements += 1;
      return inner.exec(query);
    }
  };
  return {
    db,
    count: () => totalStatements,
    reset: () => {
      totalStatements = 0;
    }
  };
}

function adReviewTask(blogId: number, email: string, patch: Partial<ReviewTask>): ReviewTask {
  return {
    id: 'tsk_r5',
    blogId,
    postId: '',
    postText: 'Pause campaign',
    network: 'metaAds',
    scheduledAt: new Date().toISOString(),
    requesterEmail: email,
    assigneeEmail: email,
    direction: 'received',
    status: 'APPROVED',
    approvedVia: 'human_session',
    actionKind: 'ad_campaign_update',
    reviewerNote: '',
    createdAt: new Date().toISOString(),
    ...patch
  } as ReviewTask;
}

describe('PR #241 CodeRabbit round-6 review follow-ups', { timeout: 30000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // [13] The confirmed no-write record must survive a restart and be visible to another instance.
  const durableBackends: Array<{
    name: string;
    open: () => Promise<{ makeRepo: () => PlatformRepository; cleanup: () => Promise<void> }>;
  }> = [
    {
      name: 'D1/SQLite',
      open: async () => {
        const { db } = createSqliteD1Adapter();
        return { makeRepo: () => new D1PlatformRepository(db), cleanup: async () => {} };
      }
    },
    {
      name: 'local-file',
      open: async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'r6-nowrite-'));
        const file = path.join(dir, 'platform-db.json');
        return {
          makeRepo: () => new NodeFilePlatformRepository(file),
          cleanup: () => fs.rm(dir, { recursive: true, force: true })
        };
      }
    }
  ];

  for (const backend of durableBackends) {
    it(`R6 approvals [13] (${backend.name}): the confirmed no-write record is durable, so an operator release works after a restart on a new instance, and only for the exact attempt`, async () => {
      const store = await backend.open();
      const env = { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN };
      const claimIso = '2026-12-01T00:00:00.000Z';
      const detail = 'Reserved for REST ad campaign update.';

      // ---- Instance 1: the attempt ends with a confirmed no-write and its release save failed.
      const repo1 = store.makeRepo();
      const app1 = await buildApp(repo1, env);
      const owner = await registerVerifiedUser(app1, `r6-durable-${backend.name === 'D1/SQLite' ? 'd1' : 'file'}@voution.test`);
      const seed = (await repo1.getUserById(owner.userId))!;
      const reserved = (id: string, opToken: string) =>
        adReviewTask(owner.blogId, owner.email, {
          id,
          actionPayload: { campaignId: 'cmp_r6', nextStatus: 'PAUSED' },
          consumedAt: claimIso,
          pendingOpToken: opToken,
          executionDetail: detail
        });
      seed.workspace.reviewTasks.unshift(
        reserved('tsk_r6_norecord', 'op_a'),
        reserved('tsk_r6_other_claim', 'op_b'),
        reserved('tsk_r6_other_token', 'op_c'),
        reserved('tsk_r6_other_marker', 'op_d'),
        reserved('tsk_r6_match', 'op_e')
      );
      await repo1.saveUser(seed);

      // Records that do NOT describe the attempt holding the reservation.
      expect(
        await persistPendingNoWriteApprovalRelease(repo1, owner.userId, 'tsk_r6_other_claim', {
          claimIso: '2026-11-30T23:59:59.000Z',
          opToken: 'op_b',
          reservationDetail: detail
        })
      ).toBe(true);
      await persistPendingNoWriteApprovalRelease(repo1, owner.userId, 'tsk_r6_other_token', {
        claimIso,
        opToken: 'op_someone_else',
        reservationDetail: detail
      });
      await persistPendingNoWriteApprovalRelease(repo1, owner.userId, 'tsk_r6_other_marker', {
        claimIso,
        opToken: 'op_d',
        reservationDetail: 'Reserved for REST inbox reply dispatch.'
      });
      // The record for the exact attempt.
      await persistPendingNoWriteApprovalRelease(repo1, owner.userId, 'tsk_r6_match', {
        claimIso,
        opToken: 'op_e',
        reservationDetail: detail
      });
      await app1.close();

      // ---- Restart: process-local state is gone; a new repository instance opens the same store.
      const taskIds = ['tsk_r6_norecord', 'tsk_r6_other_claim', 'tsk_r6_other_token', 'tsk_r6_other_marker', 'tsk_r6_match'];
      for (const id of taskIds) clearPendingNoWriteApprovalRelease(owner.userId, id);
      const repo2 = store.makeRepo();
      const app2 = await buildApp(repo2, env);
      for (const id of taskIds) expect(getPendingNoWriteApprovalRelease(owner.userId, id)).toBeUndefined();

      const release = (taskId: string, headers: Record<string, string> = browserHeaders(owner.cookie)) =>
        app2.inject({
          method: 'PATCH',
          url: `/api/v2/tasks/${taskId}`,
          headers,
          payload: { status: 'APPROVED', releaseUnfinishedReservation: true }
        });
      const loadTask = async (taskId: string) =>
        (await repo2.getUserById(owner.userId))!.workspace.reviewTasks.find((t) => t.id === taskId)!;

      // No record, or a record for another claim time / operation token / marker: still refused.
      for (const id of ['tsk_r6_norecord', 'tsk_r6_other_claim', 'tsk_r6_other_token', 'tsk_r6_other_marker']) {
        const refused = await release(id);
        expect(refused.statusCode, id).toBe(409);
        expect(refused.json().code, id).toBe('TASK_ALREADY_EXECUTED');
        const held = await loadTask(id);
        expect(held.consumedAt, id).toBe(claimIso);
        expect(held.pendingOpToken, id).toBeDefined();
      }

      // An API token can never use the durable record.
      const viaToken = await release('tsk_r6_match', owner.bearer);
      expect(viaToken.statusCode).not.toBe(200);
      expect((await loadTask('tsk_r6_match')).consumedAt).toBe(claimIso);

      // The matching record releases the reservation on the new instance.
      const released = await release('tsk_r6_match');
      expect(released.statusCode).toBe(200);
      expect(released.json().reservationReleased).toBe(true);
      const after = await loadTask('tsk_r6_match');
      expect(after.consumedAt).toBeUndefined();
      expect(after.pendingOpToken).toBeUndefined();

      // The record is single use: it is removed, and a later reservation of the same task with a new
      // claim time is not releasable.
      expect(await repo2.getApprovalNoWriteRelease(owner.userId, 'tsk_r6_match')).toBeNull();
      await app2.close();
      await store.cleanup();
    });
  }

  it('R6 approvals [13]: a record that never reached the store is not evidence, the D1 table is created on first use, and the record costs 2 statements to write and 1 to read', async () => {
    // Local-file/memory: a failed flush rolls the record back and the helper reports it as not durable.
    let failFlush = true;
    const mem = new MemoryPlatformRepository(undefined, async () => {
      if (failFlush) throw new Error('disk full');
    });
    const durable = await persistPendingNoWriteApprovalRelease(mem, 77, 'tsk_r6_mem', {
      claimIso: '2026-12-01T00:00:00.000Z',
      reservationDetail: 'Reserved for MCP inbox reply dispatch.'
    });
    expect(durable).toBe(false);
    expect(await mem.getApprovalNoWriteRelease(77, 'tsk_r6_mem')).toBeNull();
    clearPendingNoWriteApprovalRelease(77, 'tsk_r6_mem');
    failFlush = false;

    // D1: a database that has not run migration 0011 yet creates the table on first use.
    const { db } = createSqliteD1Adapter();
    const counting = wrapCountingDb(db);
    const repo = new D1PlatformRepository(counting.db);
    await repo.ensureReady();
    await db.prepare('DROP TABLE IF EXISTS approval_nowrite_releases').run();
    const row = {
      ownerUserId: 5,
      taskId: 'tsk_r6_d1',
      claimIso: '2026-12-01T00:00:00.000Z',
      reservationDetail: 'Reserved for REST ad campaign update.',
      opToken: 'op_x',
      createdAt: new Date().toISOString()
    };
    await repo.recordApprovalNoWriteRelease(row);
    expect(await repo.getApprovalNoWriteRelease(5, 'tsk_r6_d1')).toEqual(row);

    // Edge statement budget on an existing table.
    counting.reset();
    await repo.recordApprovalNoWriteRelease({ ...row, claimIso: '2026-12-02T00:00:00.000Z' });
    expect(counting.count()).toBe(2);
    counting.reset();
    expect((await repo.getApprovalNoWriteRelease(5, 'tsk_r6_d1'))?.claimIso).toBe('2026-12-02T00:00:00.000Z');
    expect(counting.count()).toBe(1);

    // Another owner never sees it, and records past the retention window are not returned.
    expect(await repo.getApprovalNoWriteRelease(6, 'tsk_r6_d1')).toBeNull();
    await repo.recordApprovalNoWriteRelease({
      ...row,
      taskId: 'tsk_r6_old',
      createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString()
    });
    expect(await repo.getApprovalNoWriteRelease(5, 'tsk_r6_old')).toBeNull();
    counting.reset();
    await repo.deleteApprovalNoWriteRelease(5, 'tsk_r6_d1');
    expect(counting.count()).toBe(1);
    expect(await repo.getApprovalNoWriteRelease(5, 'tsk_r6_d1')).toBeNull();
  });
  it('R6 publishing [10]: a manual publish retry after reconnecting to an account with no write credential stores the failure for the new account instead of keeping the old account\'s PUBLISHED receipt', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'r6-missing-cred@voution.test');

    const attemptedAt = new Date(Date.now() - 60_000).toISOString();
    const seed = (await repo.getUserById(owner.userId))!;
    // The brand is now connected to account B, but no write credential is stored for it.
    seed.workspace.brands[0].connections.twitter.connected = true;
    seed.workspace.brands[0].connections.twitter.accountId = 'tw_B';
    const post: PlannerPost = {
      id: 'pln_r6_missing_cred',
      blogId: owner.blogId,
      text: 'Round 6 missing credential retry',
      firstComment: '',
      scheduledAt: attemptedAt,
      networks: ['twitter'],
      status: 'FAILED',
      media: [],
      notes: '',
      deliveryResults: [
        {
          network: 'twitter',
          status: 'PUBLISHED',
          detail: 'Posted live on account A',
          attemptedAt,
          accountId: 'tw_A',
          providerPostId: 'tw_a_post',
          acceptedParts: ['text']
        }
      ]
    };
    seed.workspace.plannerPosts.unshift(post);
    await repo.saveUser(seed);
    expect(await repo.getOAuthCredential(owner.blogId, 'twitter')).toBeNull();

    let tweetCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (urlOf(input).includes('/2/tweets')) tweetCalls += 1;
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${post.id}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'PUBLISHED' }
    });
    expect(tweetCalls).toBe(0);

    const stored = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === post.id)!;
    expect(stored.status).not.toBe('PUBLISHED');
    const receipt = stored.deliveryResults!.find((d) => d.network === 'twitter')!;
    expect(receipt.status).toBe('FAILED');
    expect(receipt.accountId).toBe('tw_B');
    expect(receipt.detail).toContain('Missing connected write OAuth credential');
    // Account A's delivery is kept as history, not as the current result.
    expect(receipt.supersededAccountReceipts?.[0]).toMatchObject({
      status: 'PUBLISHED',
      accountId: 'tw_A',
      providerPostId: 'tw_a_post'
    });
    await app.close();
  });
  it('R6 storage [19]: a credential staged by a save whose flush is still pending is never returned to a reader, and a rejected flush leaves the previous credential', async () => {
    let parkNextFlush = false;
    let rejectParked: ((err: Error) => void) | null = null;
    let resolveParked: (() => void) | null = null;
    const repo = new MemoryPlatformRepository(undefined, () => {
      if (parkNextFlush) {
        parkNextFlush = false;
        return new Promise<void>((resolve, reject) => {
          resolveParked = resolve;
          rejectParked = reject;
        });
      }
      return Promise.resolve();
    });
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'r6-uncommitted@voution.test');
    const credential = (accountId: string) => ({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter' as const,
      accessToken: `tok_${accountId}`,
      refreshToken: null,
      expiresAt: null,
      accountId,
      accountHandle: `@${accountId}`,
      updatedAt: new Date().toISOString()
    });
    await repo.saveOAuthCredential(credential('tw_A'));

    // saveUser stages tw_B and then waits on a flush that has not completed.
    const userRow = (await repo.getUserById(owner.userId))!;
    parkNextFlush = true;
    const pendingSave = repo.saveUser(userRow, { upsertOAuthCredential: credential('tw_B') }).then(
      () => 'saved',
      () => 'failed'
    );
    await vi.waitFor(() => expect(rejectParked).not.toBeNull());

    // Every credential reader is started while the flush is pending.
    const seen: string[] = [];
    const note = (label: string, accountId: string | null | undefined) => {
      seen.push(`${label}:${accountId ?? 'none'}`);
    };
    const reads = Promise.all([
      repo.getOAuthCredential(owner.blogId, 'twitter').then((c) => note('get', c?.accountId)),
      repo.listOAuthCredentialsByBlog(owner.blogId).then((rows) => note('list', rows.map((r) => r.accountId).join(','))),
      repo.findOAuthCredentialByAccountId('twitter', 'tw_B').then((c) => note('findB', c?.accountId)),
      repo.findOAuthCredentialByAccountId('twitter', 'tw_A').then((c) => note('findA', c?.accountId))
    ]);
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    // Nothing was handed out while the save is uncommitted (on a902985 the reads return tw_B here).
    expect(seen).toEqual([]);

    rejectParked!(new Error('ENOSPC: disk full'));
    rejectParked = null;
    expect(await pendingSave).toBe('failed');
    await reads;
    expect(seen.sort()).toEqual(['findA:tw_A', 'findB:none', 'get:tw_A', 'list:tw_A']);
    expect((await repo.getOAuthCredential(owner.blogId, 'twitter'))?.accessToken).toBe('tok_tw_A');

    // A save whose flush succeeds is visible to a read that was waiting on it.
    const userRow2 = (await repo.getUserById(owner.userId))!;
    resolveParked = null;
    parkNextFlush = true;
    const committedSave = repo.saveUser(userRow2, { upsertOAuthCredential: credential('tw_C') });
    await vi.waitFor(() => expect(resolveParked).not.toBeNull());
    const waitingRead = repo.getOAuthCredential(owner.blogId, 'twitter');
    resolveParked!();
    await committedSave;
    expect((await waitingRead)?.accountId).toBe('tw_C');

    await app.close();
  });
  it('R6 publishing [2]: a post held after Trash restore (or by the scheduler) for an unverifiable pre-upgrade cover receipt cannot be manually published, the planner list carries the reason, and a new revision is not stuck', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'r6-cover-hold@voution.test');

    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const coverPost = (id: string): PlannerPost => ({
      id,
      blogId: owner.blogId,
      text: 'Custom cover post published before the upgrade',
      firstComment: '',
      scheduledAt: pastIso,
      networks: ['threads'],
      status: 'DRAFT',
      media: [
        {
          id: 'vid_r6',
          type: 'VIDEO',
          url: 'https://cdn.example.com/r6.mp4',
          thumbnailUrl: 'https://cdn.example.com/r6-cover.jpg',
          customThumbnail: true
        }
      ],
      notes: ''
    });
    const legacyDigest = await computeLegacyPlannerContentRevision(coverPost('x'));
    expect(legacyDigest).not.toBe(await computePlannerContentRevision(coverPost('x')));
    const legacyReceipt = {
      network: 'threads' as const,
      status: 'PUBLISHED' as const,
      detail: 'Published before upgrade',
      attemptedAt: pastIso,
      contentRevision: legacyDigest,
      providerPostId: 'th_old_post',
      threadPartIds: ['th_old_post'],
      acceptedParts: ['text']
    };

    const seed = (await repo.getUserById(owner.userId))!;
    seed.workspace.brands[0].connections.threads.connected = true;
    seed.workspace.brands[0].connections.threads.accountId = 'th_1';
    // Plain-revision case: the only receipt sits on a revision record that is not a checkpoint.
    seed.workspace.deletedPosts = [{ ...coverPost('pln_r6_trash_cover'), deletedAt: new Date().toISOString() }];
    seed.workspace.plannerPosts.push({
      ...coverPost('pln_r6_trash_cover-rev-abcd1234'),
      status: 'FAILED',
      deliveryResults: [legacyReceipt]
    });
    // Own-receipt case: what the scheduler leaves behind after holding a due post.
    seed.workspace.plannerPosts.push({ ...coverPost('pln_r6_sched_held'), deliveryResults: [legacyReceipt] });
    // Control: same content, no earlier delivery anywhere.
    seed.workspace.plannerPosts.push(coverPost('pln_r6_clean'));
    await repo.saveUser(seed);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'threads',
      accessToken: 'th_tok_1',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'th_1',
      accountHandle: '@th1',
      updatedAt: new Date().toISOString()
    });

    let threadsCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (urlOf(input).includes('graph.threads.net')) {
        threadsCalls += 1;
        return new Response(JSON.stringify({ id: 'th_resent', status: 'FINISHED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 200 });
    });
    const publish = (id: string, extra: Record<string, unknown> = {}) =>
      app.inject({
        method: 'PATCH',
        url: `/api/v2/planner/posts/${id}`,
        headers: browserHeaders(owner.cookie),
        payload: { status: 'PUBLISHED', ...extra }
      });
    const stored = async (id: string) =>
      (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === id)!;

    const restore = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/deleted/pln_r6_trash_cover/restore',
      headers: browserHeaders(owner.cookie)
    });
    expect(restore.statusCode).toBe(200);
    expect((await stored('pln_r6_trash_cover')).status).toBe('DRAFT');

    // The manual publish retry is refused and nothing is sent (on a902985 it re-sends the destination).
    for (const id of ['pln_r6_trash_cover', 'pln_r6_sched_held']) {
      const refused = await publish(id);
      expect(refused.statusCode, id).toBe(409);
      expect(refused.json().code, id).toBe('UNVERIFIED_LEGACY_COVER_RECEIPT');
      expect(refused.json().networks, id).toEqual(['threads']);
      expect(refused.json().error, id).toContain('predates cover-image tracking');
      expect((await stored(id)).status, id).toBe('DRAFT');
    }
    // A cover-only change keeps the pre-upgrade digest, so it does not lift the hold.
    const coverOnly = await publish('pln_r6_trash_cover', {
      media: [{ ...coverPost('x').media[0], thumbnailUrl: 'https://cdn.example.com/r6-other-cover.jpg' }]
    });
    expect(coverOnly.statusCode).toBe(409);
    expect(threadsCalls).toBe(0);

    // The planner list carries the reason for held posts only.
    const list = await app.inject({
      method: 'GET',
      url: `/api/v2/planner/posts?blogId=${owner.blogId}`,
      headers: browserHeaders(owner.cookie)
    });
    expect(list.statusCode).toBe(200);
    const listed = list.json().data as Array<{ id: string; publishHold?: { code: string; networks: string[]; reason: string } }>;
    for (const id of ['pln_r6_trash_cover', 'pln_r6_sched_held']) {
      const hold = listed.find((p) => p.id === id)?.publishHold;
      expect(hold?.code, id).toBe('UNVERIFIED_LEGACY_COVER_RECEIPT');
      expect(hold?.networks, id).toEqual(['threads']);
      expect(hold?.reason, id).toContain('predates cover-image tracking');
    }
    expect(listed.find((p) => p.id === 'pln_r6_clean')?.publishHold).toBeUndefined();
    // The derived field is never written back to storage.
    expect((await stored('pln_r6_trash_cover')) as unknown as Record<string, unknown>).not.toHaveProperty('publishHold');

    // Not stuck: a post without an earlier delivery publishes, and so does a new revision of a held one.
    const clean = await publish('pln_r6_clean');
    expect(clean.statusCode).toBe(200);
    expect((await stored('pln_r6_clean')).status).toBe('PUBLISHED');
    const callsAfterClean = threadsCalls;
    expect(callsAfterClean).toBeGreaterThan(0);
    const edited = await publish('pln_r6_trash_cover', { text: 'Custom cover post, revised after the upgrade' });
    expect(edited.statusCode).toBe(200);
    expect((await stored('pln_r6_trash_cover')).status).toBe('PUBLISHED');
    expect(threadsCalls).toBeGreaterThan(callsAfterClean);

    await app.close();
  });
});
