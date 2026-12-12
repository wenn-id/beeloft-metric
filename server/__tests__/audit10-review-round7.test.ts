import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildApp } from '../app.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import {
  computeLegacyPlannerContentRevision,
  computePlannerContentRevision
} from '../services/plannerRevision.js';
import {
  mergeDeliveryResults,
  publishPostToConnectedNetworks,
  resolveTrustedLegacyCoverNetworks
} from '../services/socialPublish.js';
import {
  FINISHED_AD_OPERATION_MARKER_AGE_MS,
  recordPendingNoWriteApprovalRelease
} from '../services/sync/remoteAdCampaigns.js';
import { indexTaggedPublications } from '../services/tagTrackers.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createFileSqliteD1Adapter } from '../storage/sqliteD1Adapter.js';
import type { EvolutionPostRow, NetworkKey, PlannerPost, PostDeliveryResult, ReviewTask } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { installVerificationTokenCapture, verifyAndIssueTestApiToken } from './testBrowserApp.js';

installVerificationTokenCapture();

const ORIGIN = 'http://127.0.0.1:4000';
const ENC_KEY = 'audit10_round7_encryption_key_32chars!';

type App = Awaited<ReturnType<typeof buildApp>>;

function browserHeaders(cookie: string): Record<string, string> {
  return { cookie, origin: ORIGIN };
}

async function registerVerifiedUser(app: App, email: string) {
  const password = 'Round7StrongPass1!';
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Round7 User', password }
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

async function newApp() {
  const { db } = createSqliteD1Adapter();
  const repo = new D1PlatformRepository(db);
  const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
  onTestFinished(async () => {
    await app.close();
  });
  return { repo, app };
}

type Owner = Awaited<ReturnType<typeof registerVerifiedUser>>;

async function seedImportedCampaign(repo: D1PlatformRepository, owner: Owner, externalId: string) {
  const adId = `meta-${owner.blogId}-${externalId}`;
  const seed = (await repo.getUserById(owner.userId))!;
  seed.workspace.user.approvedMcpScopes = ['mcp:brands:read', 'mcp:ads:read', 'mcp:ads:write'];
  seed.workspace.adCampaigns.push({
    id: adId,
    blogId: owner.blogId,
    platform: 'metaAds',
    externalId,
    source: 'imported',
    name: 'Round 7 Campaign',
    status: 'ACTIVE',
    dailyBudget: 50_000,
    spend: 0,
    impressions: 0,
    clicks: 0,
    conversions: 0,
    revenue: null,
    objective: 'OUTCOME_TRAFFIC',
    currency: 'IDR'
  });
  await repo.saveUser(seed);
  await repo.saveOAuthCredential({
    blogId: owner.blogId,
    userId: owner.userId,
    network: 'metaAds',
    accessToken: 'ads_tok_r7',
    refreshToken: null,
    expiresAt: null,
    accountId: 'act_r7',
    accountHandle: 'Ad Acct',
    updatedAt: new Date().toISOString()
  });
  return adId;
}

async function mcpCall(app: App, owner: Owner, id: number, name: string, args: Record<string, unknown>) {
  const res = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: owner.bearer,
    payload: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }
  });
  return JSON.parse(res.json().result.content[0].text) as Record<string, unknown>;
}

async function requestAndApproveAdUpdate(app: App, owner: Owner, adId: string, rpcId: number) {
  const queued = await mcpCall(app, owner, rpcId, 'request_ad_campaign_approval', {
    campaignId: adId,
    nextStatus: 'PAUSED'
  });
  const taskId = queued.taskId as string;
  const approve = await app.inject({
    method: 'PATCH',
    url: `/api/v2/tasks/${taskId}`,
    headers: browserHeaders(owner.cookie),
    payload: { status: 'APPROVED' }
  });
  expect(approve.statusCode).toBe(200);
  return taskId;
}

describe('PR #241 CodeRabbit review of 08de8b4 (round 7 follow-ups)', { timeout: 30000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('R7 [remoteAdCampaigns:255]: a Meta error response without a structured error is ambiguous and keeps the approval held', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r7-null-error@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'r7_null_error');
    const loadTask = async (taskId: string) =>
      (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find((t) => t.id === taskId)!;

    let providerBody: unknown = { error: null };
    let providerStatus = 502;
    let providerCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (urlOf(input).includes('r7_null_error')) {
        providerCalls += 1;
        return new Response(JSON.stringify(providerBody), {
          status: providerStatus,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 500 });
    });
    const patchCampaign = () =>
      app.inject({
        method: 'PATCH',
        url: `/api/v2/advertising/campaigns/${adId}`,
        headers: owner.bearer,
        payload: { status: 'PAUSED' }
      });

    // Each of these says nothing about whether Meta applied the write.
    const ambiguousBodies: unknown[] = [{ error: null }, { error: 'gateway' }, { error: {} }, { error: [] }, null, []];
    let rpcId = 1;
    for (const body of ambiguousBodies) {
      const taskId = await requestAndApproveAdUpdate(app, owner, adId, rpcId++);
      providerBody = body;
      providerStatus = 502;
      const callsBefore = providerCalls;
      const res = await patchCampaign();
      expect(res.statusCode, JSON.stringify(body)).toBe(502);
      expect(res.json().confirmedNoWrite, JSON.stringify(body)).toBeUndefined();
      const held = await loadTask(taskId);
      expect(held.consumedAt, JSON.stringify(body)).toBeTruthy();
      expect(held.noWriteEvidence, JSON.stringify(body)).toBeUndefined();
      expect(held.executionDetail, JSON.stringify(body)).toContain('Unconfirmed');
      expect(providerCalls).toBe(callsBefore + 1);
      // The held approval cannot dispatch a second provider write.
      const retry = await patchCampaign();
      expect(retry.statusCode).toBe(403);
      expect(retry.json().code).toBe('APPROVAL_REQUIRED');
      expect(providerCalls).toBe(callsBefore + 1);
    }

    // Positive control: an explicit structured Graph API rejection still releases the approval.
    const rejectedTaskId = await requestAndApproveAdUpdate(app, owner, adId, rpcId++);
    providerBody = { error: { message: 'Invalid parameter', type: 'OAuthException', code: 100 } };
    providerStatus = 400;
    const rejected = await patchCampaign();
    expect(rejected.statusCode).toBe(502);
    expect(rejected.json().error).toBe('Invalid parameter');
    const released = await loadTask(rejectedTaskId);
    expect(released.consumedAt).toBeUndefined();
    expect(released.executionDetail).toContain('Upstream rejected (no write)');
  });

  it('R7 [mcpServer:2190]: get_approval_status reports a consumed task as ready only with the matching MCP no-write evidence', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r7-ready@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'r7_ready');
    const taskId = await requestAndApproveAdUpdate(app, owner, adId, 1);
    const claimIso = '2026-12-01T00:00:00.000Z';

    const setReservation = async (patch: Partial<ReviewTask>) => {
      const row = (await repo.getUserById(owner.userId))!;
      const task = row.workspace.reviewTasks.find((t) => t.id === taskId)!;
      delete task.consumedAt;
      delete task.pendingOpToken;
      delete task.noWriteEvidence;
      Object.assign(task, patch);
      await repo.saveUser(row);
    };
    const ready = async (rpcId: number) =>
      (await mcpCall(app, owner, rpcId, 'get_approval_status', { taskId })).readyToExecute;

    await setReservation({});
    expect(await ready(2)).toBe(true);

    // Consumed with no evidence: blocked.
    await setReservation({
      consumedAt: claimIso,
      pendingOpToken: 'adop_r7',
      executionDetail: 'Reserved for MCP ad campaign update.'
    });
    expect(await ready(3)).toBe(false);

    // Evidence for another attempt (different operation token): blocked.
    await setReservation({
      consumedAt: claimIso,
      pendingOpToken: 'adop_r7',
      executionDetail: 'Reserved for MCP ad campaign update.',
      noWriteEvidence: {
        claimIso,
        opToken: 'adop_other',
        reservationDetail: 'Reserved for MCP ad campaign update.'
      }
    });
    expect(await ready(4)).toBe(false);

    // Evidence for a REST reservation is not executable through MCP: blocked.
    await setReservation({
      consumedAt: claimIso,
      pendingOpToken: 'adop_r7',
      executionDetail: 'Reserved for REST ad campaign update.',
      noWriteEvidence: {
        claimIso,
        opToken: 'adop_r7',
        reservationDetail: 'Reserved for REST ad campaign update.'
      }
    });
    expect(await ready(5)).toBe(false);

    // Matching evidence for this exact MCP attempt: execute_approved_action accepts it, so ready.
    await setReservation({
      consumedAt: claimIso,
      pendingOpToken: 'adop_r7',
      executionDetail: 'Reserved for MCP ad campaign update.',
      noWriteEvidence: {
        claimIso,
        opToken: 'adop_r7',
        reservationDetail: 'Reserved for MCP ad campaign update.'
      }
    });
    expect(await ready(6)).toBe(true);
  });

  it('R7 [socialPublish:627]: thread progress recorded on another account is not stamped onto a failure for the new account', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r7-progress@voution.test');
    const connect = async (accountId: string, withCredential: boolean) => {
      const row = (await repo.getUserById(owner.userId))!;
      row.workspace.brands[0].connections.threads.connected = true;
      row.workspace.brands[0].connections.threads.accountId = accountId;
      await repo.saveUser(row);
      if (withCredential) {
        await repo.saveOAuthCredential({
          blogId: owner.blogId,
          userId: owner.userId,
          network: 'threads',
          accessToken: `tok_${accountId}`,
          refreshToken: null,
          expiresAt: new Date(Date.now() + 86400_000).toISOString(),
          accountId,
          accountHandle: `@${accountId}`,
          updatedAt: new Date().toISOString()
        });
      } else {
        await repo.deleteOAuthCredential(owner.blogId, 'threads');
      }
      return (await repo.getUserById(owner.userId))!.workspace;
    };
    const attemptedAt = new Date(Date.now() - 60_000).toISOString();
    const post: PlannerPost = {
      id: 'pln_r7_progress',
      blogId: owner.blogId,
      text: 'Round 7 thread root',
      firstComment: '',
      scheduledAt: attemptedAt,
      networks: ['threads'],
      status: 'FAILED',
      media: [],
      notes: '',
      networkOverrides: { threads: { threadParts: ['Round 7 thread root', 'Round 7 second part'] } }
    };
    const contentRevision = await computePlannerContentRevision(post);
    const partialOnA: PostDeliveryResult = {
      network: 'threads',
      status: 'FAILED',
      detail: 'Thread interrupted after part 1',
      attemptedAt,
      accountId: 'th_A',
      contentRevision,
      threadPartIds: ['th_a_root'],
      threadRootAttemptedAt: attemptedAt,
      acceptedParts: ['text']
    };

    const createCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = urlOf(input);
      if (url.includes('graph.threads.net')) {
        if (!url.includes('threads_publish')) createCalls.push(url);
        return new Response(JSON.stringify({ id: `th_b_${createCalls.length}`, status: 'FINISHED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 200 });
    });

    // The brand now points at account B, which has no usable write credential yet.
    const noCredential = await publishPostToConnectedNetworks({
      repo,
      workspace: await connect('th_B', false),
      post: { ...post, deliveryResults: [partialOnA] }
    });
    expect(createCalls).toHaveLength(0);
    const failedOnB = noCredential.deliveryResults.find((d) => d.network === 'threads')!;
    expect(failedOnB.status).toBe('FAILED');
    expect(failedOnB.accountId).toBe('th_B');
    expect(failedOnB.threadPartIds).toBeUndefined();
    expect(failedOnB.threadRootAttemptedAt).toBeUndefined();

    // What the publish route persists, then a retry once B's credential is usable: B must start
    // at the root part instead of replying to a root it never published.
    const stored = mergeDeliveryResults([partialOnA], noCredential.deliveryResults);
    const retried = await publishPostToConnectedNetworks({
      repo,
      workspace: await connect('th_B', true),
      post: { ...post, deliveryResults: stored }
    });
    expect(retried.allSucceeded).toBe(true);
    expect(createCalls).toHaveLength(2);
    expect(createCalls[0]).not.toContain('reply_to_id');
    expect(createCalls.join(' ')).not.toContain('th_a_root');
    const publishedOnB = retried.deliveryResults.find((d) => d.network === 'threads')!;
    expect(publishedOnB.accountId).toBe('th_B');
    expect(publishedOnB.threadPartIds).toHaveLength(2);
    expect(publishedOnB.threadPartIds).not.toContain('th_a_root');

    // Same-account progress is still resumable after a pre-credential failure.
    createCalls.length = 0;
    const sameAccount = await publishPostToConnectedNetworks({
      repo,
      workspace: await connect('th_A', false),
      post: { ...post, deliveryResults: [partialOnA] }
    });
    const failedOnA = sameAccount.deliveryResults.find((d) => d.network === 'threads')!;
    expect(failedOnA.status).toBe('FAILED');
    expect(failedOnA.accountId).toBe('th_A');
    expect(failedOnA.threadPartIds).toEqual(['th_a_root']);
    const resumed = await publishPostToConnectedNetworks({
      repo,
      workspace: await connect('th_A', true),
      post: { ...post, deliveryResults: sameAccount.deliveryResults }
    });
    expect(resumed.allSucceeded).toBe(true);
    expect(createCalls).toHaveLength(1);
    expect(createCalls[0]).toContain('reply_to_id=th_a_root');
  });

  it('R7 [socialPublish:335]: checkpoint cover evidence for account B does not upgrade a legacy receipt recorded for account A', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r7-upgrade@voution.test');
    const connect = async (accountId: string) => {
      const row = (await repo.getUserById(owner.userId))!;
      row.workspace.brands[0].connections.threads.connected = true;
      row.workspace.brands[0].connections.threads.accountId = accountId;
      await repo.saveUser(row);
      await repo.saveOAuthCredential({
        blogId: owner.blogId,
        userId: owner.userId,
        network: 'threads',
        accessToken: `tok_${accountId}`,
        refreshToken: null,
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
        accountId,
        accountHandle: `@${accountId}`,
        updatedAt: new Date().toISOString()
      });
      return (await repo.getUserById(owner.userId))!.workspace;
    };
    const attemptedAt = new Date(Date.now() - 60_000).toISOString();
    const post: PlannerPost = {
      id: 'pln_r7_upgrade',
      blogId: owner.blogId,
      text: 'Round 7 custom cover post',
      firstComment: '',
      scheduledAt: attemptedAt,
      networks: ['threads'],
      status: 'FAILED',
      media: [
        {
          id: 'vid_r7',
          type: 'VIDEO',
          url: 'https://cdn.example.com/r7.mp4',
          thumbnailUrl: 'https://cdn.example.com/r7-cover.jpg',
          customThumbnail: true
        }
      ],
      notes: ''
    };
    const legacyDigest = await computeLegacyPlannerContentRevision(post);
    const currentDigest = await computePlannerContentRevision(post);
    expect(legacyDigest).not.toBe(currentDigest);
    const legacyOnA: PostDeliveryResult = {
      network: 'threads',
      status: 'PUBLISHED',
      detail: 'Published on account A before cover tracking',
      attemptedAt,
      accountId: 'th_A',
      contentRevision: legacyDigest,
      providerPostId: 'th_a_post',
      threadPartIds: ['th_a_post'],
      acceptedParts: ['text']
    };
    // Immutable checkpoint: the current cover was confirmed on account B only.
    const checkpoint: PlannerPost = {
      ...post,
      id: 'pln_r7_upgrade-rev-abcd1234',
      receiptCheckpoint: true,
      deliveryResults: [
        {
          network: 'threads',
          status: 'PUBLISHED',
          detail: 'Posted live',
          attemptedAt,
          accountId: 'th_B',
          contentRevision: currentDigest,
          providerPostId: 'th_b_checkpoint',
          acceptedParts: ['text']
        }
      ]
    };

    let threadsCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (urlOf(input).includes('graph.threads.net')) {
        threadsCalls += 1;
        return new Response(JSON.stringify({ id: `th_new_${threadsCalls}`, status: 'FINISHED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 200 });
    });

    const expectedB: Partial<Record<NetworkKey, string>> = { threads: 'th_B' };
    const trusted = await resolveTrustedLegacyCoverNetworks({
      plannerPosts: [checkpoint],
      post: { ...post, deliveryResults: [legacyOnA] },
      expectedDestinationAccountIds: expectedB
    });
    expect(trusted.has('threads')).toBe(true);

    // Scheduled-style dispatch to B with A's legacy receipt still on the active post.
    const toB = await publishPostToConnectedNetworks({
      repo,
      workspace: await connect('th_B'),
      post: { ...post, deliveryResults: [legacyOnA] },
      expectedDestinationAccountIds: expectedB,
      trustedLegacyCoverNetworks: trusted
    });
    const receiptB = toB.deliveryResults.find((d) => d.network === 'threads')!;
    expect(receiptB.accountId).toBe('th_B');
    // A's receipt must not be recorded as a delivery of the current (cover-aware) content.
    const allReceipts = [receiptB, ...(receiptB.supersededAccountReceipts ?? [])];
    expect(allReceipts.some((r) => r.accountId === 'th_A' && r.contentRevision === currentDigest)).toBe(false);

    // A later retry to A must send the current cover instead of reporting "already published".
    const stored = mergeDeliveryResults([legacyOnA], toB.deliveryResults);
    const callsBeforeA = threadsCalls;
    const toA = await publishPostToConnectedNetworks({
      repo,
      workspace: await connect('th_A'),
      post: { ...post, deliveryResults: stored },
      expectedDestinationAccountIds: { threads: 'th_A' }
    });
    expect(toA.summaryNote).not.toContain('already published');
    expect(threadsCalls).toBeGreaterThan(callsBeforeA);
    expect(toA.deliveryResults.find((d) => d.network === 'threads')!.accountId).toBe('th_A');

    // B's own legacy receipt is still upgraded when B is the verified target.
    const legacyOnB: PostDeliveryResult = { ...legacyOnA, accountId: 'th_B', providerPostId: 'th_b_post', threadPartIds: ['th_b_post'] };
    const callsBeforeOwn = threadsCalls;
    const ownUpgrade = await publishPostToConnectedNetworks({
      repo,
      workspace: await connect('th_B'),
      post: { ...post, deliveryResults: [legacyOnB] },
      expectedDestinationAccountIds: expectedB,
      trustedLegacyCoverNetworks: trusted
    });
    expect(threadsCalls).toBe(callsBeforeOwn);
    expect(ownUpgrade.summaryNote).toContain('already published');
    expect(ownUpgrade.deliveryResults.find((d) => d.network === 'threads')).toMatchObject({
      accountId: 'th_B',
      contentRevision: currentDigest,
      providerPostId: 'th_b_post'
    });
  });

  it('R7 [types:1041]: a confirmed delivery kept as superseded history still counts in hashtag tracking', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r7-tags@voution.test');
    const workspace = (await repo.getUserById(owner.userId))!.workspace;
    const brand = workspace.brands[0];
    const day1 = '2026-11-20T03:00:00.000Z';
    const day2 = '2026-11-21T03:00:00.000Z';
    const publishedOnA: PostDeliveryResult = {
      network: 'twitter',
      status: 'PUBLISHED',
      detail: 'Posted live on account A',
      attemptedAt: day1,
      accountId: 'tw_A',
      providerPostId: 'tw_a_post',
      acceptedParts: ['text']
    };
    const taggedPost = (id: string, deliveryResults: PostDeliveryResult[]): PlannerPost => ({
      id,
      blogId: owner.blogId,
      text: 'Launch day #r7launch',
      firstComment: '',
      scheduledAt: day1,
      networks: ['twitter'],
      status: 'FAILED',
      media: [],
      notes: '',
      deliveryResults
    });
    // What the publish route stores after an unchanged retry to account B fails.
    const afterFailedRetry = mergeDeliveryResults(
      [publishedOnA],
      [{ network: 'twitter', status: 'FAILED', detail: 'Forbidden', attemptedAt: day2, accountId: 'tw_B' }]
    );
    expect(afterFailedRetry[0]).toMatchObject({ status: 'FAILED', accountId: 'tw_B' });
    workspace.plannerPosts = [taggedPost('pln_r7_tag', afterFailedRetry)];
    workspace.deletedPosts = [];
    const inventoryRow: EvolutionPostRow = {
      id: 'tp-pln_r7_tag-twitter',
      blogId: owner.blogId,
      network: 'twitter',
      title: 'Launch day #r7launch',
      publishedAt: '2026-11-20',
      format: 'TEXT',
      impressions: 120,
      reach: null,
      engagementRate: null,
      clicks: 7,
      plannerPostId: 'pln_r7_tag',
      providerPostId: 'tw_a_post'
    };

    const entries = indexTaggedPublications(workspace, brand, [inventoryRow]).get('r7launch') ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ plannerPostId: 'pln_r7_tag', network: 'twitter', impressions: 120, clicks: 7 });

    // B later succeeds: both deliveries are real publications, each matched to its own provider post.
    const afterBSucceeds = mergeDeliveryResults(afterFailedRetry, [
      {
        network: 'twitter',
        status: 'PUBLISHED',
        detail: 'Posted live on account B',
        attemptedAt: day2,
        accountId: 'tw_B',
        providerPostId: 'tw_b_post',
        acceptedParts: ['text']
      }
    ]);
    workspace.plannerPosts = [taggedPost('pln_r7_tag', afterBSucceeds)];
    const inventoryRowB: EvolutionPostRow = {
      ...inventoryRow,
      id: 'tp-pln_r7_tag-twitter-b',
      publishedAt: '2026-11-21',
      impressions: 30,
      clicks: 2,
      providerPostId: 'tw_b_post'
    };
    const both = indexTaggedPublications(workspace, brand, [inventoryRow, inventoryRowB]).get('r7launch') ?? [];
    expect(both).toHaveLength(2);
    expect(both.map((e) => e.impressions).sort()).toEqual([120, 30]);

    // The same delivery reported by a revision record's current receipt is not counted twice.
    workspace.plannerPosts = [
      taggedPost('pln_r7_tag', afterFailedRetry),
      { ...taggedPost('pln_r7_tag-rev-abcd1234', [publishedOnA]), status: 'PUBLISHED' }
    ];
    const deduped = indexTaggedPublications(workspace, brand, [inventoryRow]).get('r7launch') ?? [];
    expect(deduped).toHaveLength(1);
    expect(deduped[0].plannerPostId).toBe('pln_r7_tag-rev-abcd1234');
  });

  const coverPost = (blogId: number, id: string, scheduledAt: string): PlannerPost => ({
    id,
    blogId,
    text: 'Custom cover post published before the upgrade',
    firstComment: '',
    scheduledAt,
    networks: ['threads'],
    status: 'SCHEDULED',
    media: [
      {
        id: 'vid_r7',
        type: 'VIDEO',
        url: 'https://cdn.example.com/r7.mp4',
        thumbnailUrl: 'https://cdn.example.com/r7-cover.jpg',
        customThumbnail: true
      }
    ],
    notes: ''
  });

  it('R7 [productionExtras:2305]: Trash restore holds a custom-cover post whose revision record carries an unstamped PUBLISHED receipt', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r7-restore@voution.test');
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const unstampedReceipt: PostDeliveryResult = {
      network: 'threads',
      status: 'PUBLISHED',
      detail: 'Published before receipts carried a content revision',
      attemptedAt: new Date(Date.now() - 86400_000).toISOString(),
      providerPostId: 'th_old_post',
      acceptedParts: ['text']
    };
    const seed = (await repo.getUserById(owner.userId))!;
    seed.workspace.brands[0].connections.threads.connected = true;
    seed.workspace.brands[0].connections.threads.accountId = 'th_1';
    seed.workspace.deletedPosts = [
      { ...coverPost(owner.blogId, 'pln_r7_trash_same', futureIso), deletedAt: new Date().toISOString() },
      { ...coverPost(owner.blogId, 'pln_r7_trash_other', futureIso), deletedAt: new Date().toISOString() }
    ];
    seed.workspace.plannerPosts.push(
      // Same content as the trashed post: the destination may already carry this post.
      {
        ...coverPost(owner.blogId, 'pln_r7_trash_same-rev-abcd1234', futureIso),
        status: 'PUBLISHED',
        deliveryResults: [unstampedReceipt]
      },
      // An earlier revision with different copy: says nothing about the current content.
      {
        ...coverPost(owner.blogId, 'pln_r7_trash_other-rev-abcd1234', futureIso),
        text: 'Earlier copy that was replaced before the post was trashed',
        status: 'PUBLISHED',
        deliveryResults: [unstampedReceipt]
      }
    );
    await repo.saveUser(seed);

    const restore = async (id: string) => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v2/planner/deleted/${id}/restore`,
        headers: browserHeaders(owner.cookie)
      });
      expect(res.statusCode).toBe(200);
      return (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === id)!;
    };

    const held = await restore('pln_r7_trash_same');
    expect(held.status).toBe('DRAFT');
    expect(held.notes).toContain('predates cover-image tracking');
    const dueAfterRestore = await repo.listDueScheduledPosts(new Date(Date.now() + 7200_000).toISOString(), {
      onlyUserId: owner.userId
    });
    expect(dueAfterRestore.map((d) => d.postId)).not.toContain('pln_r7_trash_same');

    // With the manual-publish hold in place, the held DRAFT cannot be sent again by hand either.
    let providerCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      providerCalls += 1;
      return new Response('{}', { status: 500 });
    });
    const manual = await app.inject({
      method: 'PATCH',
      url: '/api/v2/planner/posts/pln_r7_trash_same',
      headers: browserHeaders(owner.cookie),
      payload: { status: 'PUBLISHED' }
    });
    expect(manual.statusCode).toBe(409);
    expect(manual.json().code).toBe('UNVERIFIED_LEGACY_COVER_RECEIPT');
    expect(providerCalls).toBe(0);
    vi.restoreAllMocks();

    // Control: an unstamped receipt for other content does not hold the restored post.
    const requeued = await restore('pln_r7_trash_other');
    expect(requeued.status).toBe('SCHEDULED');
  });

  it('R7 [scheduler:385]: the legacy-cover hold is not applied to a newer revision saved while the tick was running', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r7-sched@voution.test');
    const dueIso = new Date(Date.now() - 60_000).toISOString();
    const legacyDigest = await computeLegacyPlannerContentRevision(coverPost(owner.blogId, 'x', dueIso));
    const legacyReceipt: PostDeliveryResult = {
      network: 'threads',
      status: 'PUBLISHED',
      detail: 'Published before upgrade',
      attemptedAt: dueIso,
      contentRevision: legacyDigest,
      providerPostId: 'th_old_post',
      threadPartIds: ['th_old_post'],
      acceptedParts: ['text']
    };
    const seed = (await repo.getUserById(owner.userId))!;
    seed.workspace.brands[0].connections.threads.connected = true;
    seed.workspace.brands[0].connections.threads.accountId = 'th_1';
    seed.workspace.plannerPosts.push(
      { ...coverPost(owner.blogId, 'pln_r7_race', dueIso), deliveryResults: [legacyReceipt] },
      { ...coverPost(owner.blogId, 'pln_r7_still_held', dueIso), deliveryResults: [legacyReceipt] }
    );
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

    // A signed-in user edits the caption and reschedules right after the tick has read the post
    // (and its legacy receipt) but before the hold mutation runs.
    const newScheduleIso = new Date(Date.now() + 3600_000).toISOString();
    const realClaim = repo.claimScheduledPost.bind(repo);
    const realGetUser = repo.getUserById.bind(repo);
    let claimedRacePost = false;
    let edited = false;
    let editStatus = 0;
    vi.spyOn(repo, 'claimScheduledPost').mockImplementation(async (postId, staleSeconds) => {
      const token = await realClaim(postId, staleSeconds);
      if (postId === 'pln_r7_race' && token) claimedRacePost = true;
      return token;
    });
    vi.spyOn(repo, 'getUserById').mockImplementation(async (userId, hydration) => {
      const snapshot = await realGetUser(userId, hydration);
      if (claimedRacePost && !edited && userId === owner.userId) {
        edited = true;
        const edit = await app.inject({
          method: 'PATCH',
          url: '/api/v2/planner/posts/pln_r7_race',
          headers: browserHeaders(owner.cookie),
          payload: { text: 'Edited caption saved during the scheduler tick', scheduledAt: newScheduleIso, status: 'SCHEDULED' }
        });
        editStatus = edit.statusCode;
      }
      return snapshot;
    });

    const sched = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    vi.restoreAllMocks();
    expect(edited).toBe(true);
    expect(editStatus).toBe(200);
    expect(threadsCalls).toBe(0);
    expect(sched.publishedCount).toBe(0);

    const after = (await repo.getUserById(owner.userId))!;
    const racePost = after.workspace.plannerPosts.find((p) => p.id === 'pln_r7_race')!;
    expect(racePost.text).toBe('Edited caption saved during the scheduler tick');
    // The edit cleared the legacy receipt, so nothing on the new revision is unverified.
    expect((racePost.deliveryResults ?? []).some((d) => d.contentRevision === legacyDigest)).toBe(false);
    expect(racePost.status).toBe('SCHEDULED');
    expect(racePost.notes ?? '').not.toContain('predates cover-image tracking');
    expect(after.workspace.notifications.some((n) => n.id.startsWith('ntf-cover-hold-pln_r7_race'))).toBe(false);
    // The new schedule is still queued (not finalized as FAILED) for its new time.
    const queued = await repo.listDueScheduledPosts(new Date(Date.now() + 7200_000).toISOString(), {
      onlyUserId: owner.userId
    });
    expect(queued.map((d) => d.postId)).toContain('pln_r7_race');
    const dueNow = await repo.listDueScheduledPosts(new Date().toISOString(), { onlyUserId: owner.userId });
    expect(dueNow.map((d) => d.postId)).not.toContain('pln_r7_race');

    // Control: an unchanged post with the same unverified receipt is still held.
    const stillHeld = after.workspace.plannerPosts.find((p) => p.id === 'pln_r7_still_held')!;
    expect(stillHeld.status).toBe('DRAFT');
    expect(stillHeld.notes).toContain('predates cover-image tracking');
  });

  it('R7 [productionCore:5933]: a marker left by a finished attempt whose cleanup and evidence saves all failed is retired without reopening its approval', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r7-marker@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'r7_marker');
    const loadTask = async (taskId: string) =>
      (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find((t) => t.id === taskId)!;
    const loadCampaign = async () =>
      (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find((c) => c.id === adId)!;

    let providerRejects = true;
    let providerWrites = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (urlOf(input).includes('r7_marker')) {
        if ((init?.method || 'GET').toUpperCase() === 'POST') {
          providerWrites += 1;
          return providerRejects
            ? Response.json({ success: false, error: { message: 'Rejected by test provider', code: 100 } })
            : Response.json({ success: true });
        }
        // The extra read-back used to reconcile overlapping edits is unavailable.
        return new Response('{}', { status: 500 });
      }
      return new Response('{}', { status: 500 });
    });
    const patchCampaign = () =>
      app.inject({
        method: 'PATCH',
        url: `/api/v2/advertising/campaigns/${adId}`,
        headers: owner.bearer,
        payload: { status: 'PAUSED' }
      });

    // Attempt 1: Meta explicitly rejects, then all three cleanup saves and the evidence save fail.
    const firstTask = await requestAndApproveAdUpdate(app, owner, adId, 1);
    const saveNormally = repo.saveUser.bind(repo);
    let failedSaves = 0;
    const saveSpy = vi.spyOn(repo, 'saveUser').mockImplementation(async (user, options) => {
      const task = user.workspace.reviewTasks.find((item) => item.id === firstTask);
      if (task?.executionDetail?.startsWith('Upstream rejected (no write):') || task?.noWriteEvidence) {
        failedSaves += 1;
        throw new Error('Simulated storage failure');
      }
      await saveNormally(user, options);
    });
    const stranded = await patchCampaign();
    saveSpy.mockRestore();
    expect(failedSaves).toBe(4);
    expect(stranded.statusCode).toBe(503);
    expect(stranded.json().code).toBe('APPROVAL_RELEASE_PENDING');
    expect(stranded.json().error).toContain('Request a fresh approval');
    const strandedTask = await loadTask(firstTask);
    const oldMarker = strandedTask.pendingOpToken!;
    expect(oldMarker).toBeTruthy();
    expect(strandedTask.consumedAt).toBeTruthy();
    expect(strandedTask.noWriteEvidence).toBeUndefined();
    expect((await loadCampaign()).activeStatusOps).toEqual([oldMarker]);

    providerRejects = false;

    // While the old reservation is recent it may still be in flight: its marker is kept, so a
    // fresh approval is still reconciled as an overlapping edit (and fails closed here).
    const recentTask = await requestAndApproveAdUpdate(app, owner, adId, 2);
    const overlapped = await patchCampaign();
    expect(overlapped.statusCode).toBe(502);
    expect(overlapped.json().code).toBe('PROVIDER_RECONCILIATION_FAILED');
    expect((await loadCampaign()).activeStatusOps).toEqual([oldMarker]);
    expect((await loadTask(recentTask)).consumedAt).toBeTruthy();

    // Once the old attempt can no longer be running, a fresh approval proceeds on its own.
    const fresh = await requestAndApproveAdUpdate(app, owner, adId, 3);
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(Date.now() + FINISHED_AD_OPERATION_MARKER_AGE_MS + 1000);
    const writesBefore = providerWrites;
    const resumed = await patchCampaign();
    expect(resumed.statusCode).toBe(200);
    expect(providerWrites).toBe(writesBefore + 1);
    const cmp = await loadCampaign();
    expect(cmp.status).toBe('PAUSED');
    expect(cmp.activeStatusOps ?? []).toEqual([]);
    expect(cmp.statusOverlapDetected ?? false).toBe(false);
    expect((await loadTask(fresh)).consumedAt).toBeTruthy();

    // Retiring the marker did not reopen the first approval: it stays consumed, cannot be
    // released without evidence, and cannot dispatch another write.
    const stillHeld = await loadTask(firstTask);
    expect(stillHeld.consumedAt).toBe(strandedTask.consumedAt);
    expect(stillHeld.pendingOpToken).toBe(oldMarker);
    const release = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${firstTask}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED', releaseUnfinishedReservation: true }
    });
    expect(release.statusCode).toBe(409);
    expect(release.json().code).toBe('TASK_ALREADY_EXECUTED');
    const replay = await patchCampaign();
    expect(replay.statusCode).toBe(403);
    expect(replay.json().code).toBe('APPROVAL_REQUIRED');
    expect(providerWrites).toBe(writesBefore + 1);
  });

  it('R7 [vps-reencrypt-credentials:39]: --verify-only opens the database read-only and leaves it byte-for-byte unchanged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'voution-verify-only-'));
    onTestFinished(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    const file = join(dir, 'platform.sqlite');
    const nextKey = 'audit10_round7_next_encryption_key_32!';

    // A real database holding one credential that is still on the previous key.
    const seedHandle = createFileSqliteD1Adapter(file);
    const seedRepo = new D1PlatformRepository(seedHandle.db, { encryptionKey: ENC_KEY });
    const app = await buildApp(seedRepo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'r7-verify-only@voution.test');
    await seedRepo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_tok_verify_only',
      refreshToken: null,
      expiresAt: null,
      accountId: 'tw_vo',
      accountHandle: '@vo',
      updatedAt: new Date().toISOString()
    });
    await app.close();
    seedHandle.checkpointAndClose();
    // Like a restored backup copy: rollback-journal mode, so any journal-mode change, schema
    // setup, maintenance write or checkpoint by the checker shows up in the file bytes.
    const prep = new DatabaseSync(file);
    prep.exec('PRAGMA journal_mode = DELETE;');
    prep.close();
    const digest = async () => createHash('sha256').update(await readFile(file)).digest('hex');
    const before = await digest();

    // The adapter in read-only mode refuses writes at the SQLite level.
    const readOnlyHandle = createFileSqliteD1Adapter(file, { readOnly: true });
    await expect(
      readOnlyHandle.db.prepare("UPDATE platform_meta SET value_json = '{}' WHERE key = 'global'").run()
    ).rejects.toThrow(/readonly/i);
    const viaRepo = await new D1PlatformRepository(readOnlyHandle.db, {
      encryptionKey: nextKey,
      previousEncryptionKeys: [ENC_KEY]
    }).verifyStoredCredentialEncryption({ readOnly: true });
    expect(viaRepo.notOnPrimaryKey.oauthCredentials).toBe(1);
    readOnlyHandle.checkpointAndClose();
    expect(await digest()).toBe(before);

    // The shipped command itself, run the way the release notes describe.
    const repoRoot = resolve(__dirname, '../..');
    const run = (args: string[], dbPath: string) =>
      new Promise<{ code: number; out: string }>((done) => {
        execFile(
          process.execPath,
          [join(repoRoot, 'node_modules/tsx/dist/cli.mjs'), join(repoRoot, 'scripts/vps-reencrypt-credentials.ts'), ...args],
          {
            cwd: repoRoot,
            env: {
              ...process.env,
              SQLITE_DB_PATH: dbPath,
              APP_ENCRYPTION_KEY: nextKey,
              APP_ENCRYPTION_KEY_PREVIOUS: ENC_KEY
            }
          },
          (err, stdout, stderr) => {
            const code = err ? (typeof err.code === 'number' ? err.code : 99) : 0;
            done({ code, out: `${stdout}\n${stderr}` });
          }
        );
      });
    const verify = await run(['--verify-only'], file);
    expect(verify.out).toContain('"oauthCredentials":1');
    expect(verify.code).toBe(1);
    expect(await digest()).toBe(before);
    expect(existsSync(`${file}-wal`)).toBe(false);

    // A file that is not an initialised Voution database is an error, not "0 left", and is not
    // turned into one by the check.
    const emptyFile = join(dir, 'empty.sqlite');
    const empty = new DatabaseSync(emptyFile);
    empty.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY);');
    empty.close();
    const emptyBefore = createHash('sha256').update(await readFile(emptyFile)).digest('hex');
    const onEmpty = await run(['--verify-only'], emptyFile);
    expect(onEmpty.code).toBe(2);
    expect(onEmpty.out).toContain('missing table(s)');
    expect(createHash('sha256').update(await readFile(emptyFile)).digest('hex')).toBe(emptyBefore);

    // Without the flag the command still re-encrypts and then passes.
    const rotate = await run([], file);
    expect(rotate.code).toBe(0);
    expect(await digest()).not.toBe(before);
  });

  it('R7 [round5 test:210]: evidence stored for an earlier attempt does not release a later reservation on the same task', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r7-stale-evidence@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'r7_stale_evidence');
    const taskId = await requestAndApproveAdUpdate(app, owner, adId, 1);
    const detail = 'Reserved for REST ad campaign update.';
    const firstClaim = '2026-12-01T00:00:00.000Z';

    const mutateTask = async (apply: (task: ReviewTask) => void) => {
      const user = (await repo.getUserById(owner.userId))!;
      apply(user.workspace.reviewTasks.find((t) => t.id === taskId)!);
      await repo.saveUser(user);
    };
    const loadTask = async () =>
      (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find((t) => t.id === taskId)!;
    const release = () =>
      app.inject({
        method: 'PATCH',
        url: `/api/v2/tasks/${taskId}`,
        headers: browserHeaders(owner.cookie),
        payload: { status: 'APPROVED', releaseUnfinishedReservation: true }
      });

    // Attempt 1 is reserved and its confirmed no-write evidence really is stored on the task.
    await mutateTask((task) => {
      task.consumedAt = firstClaim;
      task.pendingOpToken = 'op_r7_first';
      task.executionDetail = detail;
    });
    expect(
      await recordPendingNoWriteApprovalRelease(repo, owner.userId, taskId, {
        claimIso: firstClaim,
        opToken: 'op_r7_first',
        reservationDetail: detail
      })
    ).toBe(true);
    expect((await loadTask()).noWriteEvidence).toMatchObject({ claimIso: firstClaim, opToken: 'op_r7_first' });

    // A later attempt with a different operation token: the old evidence is still stored.
    await mutateTask((task) => {
      task.pendingOpToken = 'op_r7_second';
    });
    expect((await loadTask()).noWriteEvidence).toMatchObject({ opToken: 'op_r7_first' });
    const otherToken = await release();
    expect(otherToken.statusCode).toBe(409);
    expect(otherToken.json().code).toBe('TASK_ALREADY_EXECUTED');
    expect((await loadTask()).consumedAt).toBe(firstClaim);
    expect((await loadTask()).pendingOpToken).toBe('op_r7_second');

    // A later attempt with a different claim time: same result.
    const secondClaim = '2026-12-02T00:00:00.000Z';
    await mutateTask((task) => {
      task.pendingOpToken = 'op_r7_first';
      task.consumedAt = secondClaim;
    });
    expect((await loadTask()).noWriteEvidence).toMatchObject({ claimIso: firstClaim });
    const otherClaim = await release();
    expect(otherClaim.statusCode).toBe(409);
    expect(otherClaim.json().code).toBe('TASK_ALREADY_EXECUTED');
    expect((await loadTask()).consumedAt).toBe(secondClaim);

    // The MCP view of the same task does not report it as recoverable either.
    const status = await mcpCall(app, owner, 99, 'get_approval_status', { taskId });
    expect(status.readyToExecute).toBe(false);

    // Control: once the stored evidence matches the reservation again, the release goes through.
    await mutateTask((task) => {
      task.consumedAt = firstClaim;
    });
    const released = await release();
    expect(released.statusCode).toBe(200);
    expect(released.json().reservationReleased).toBe(true);
    expect((await loadTask()).consumedAt).toBeUndefined();
  });
});
