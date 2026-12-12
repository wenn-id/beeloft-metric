import { mockPublicHttps } from './mockPublicHttps.js';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildApp } from '../app.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import {
  computeLegacyPlannerContentRevision,
  computePlannerContentRevision
} from '../services/plannerRevision.js';
import { mergeSyncedBrandState } from '../services/sync/brandStateMerge.js';
import { publishPostToConnectedNetworks, findArchivedReceiptsForCurrentContent, resolveLegacyCoverPublishHold } from '../services/socialPublish.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { NetworkKey, PlannerPost, PlatformRepository, PostDeliveryResult } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { installVerificationTokenCapture, verifyAndIssueTestApiToken } from './testBrowserApp.js';

installVerificationTokenCapture();

const ORIGIN = 'http://127.0.0.1:4000';
const ENC_KEY = 'audit10_round9_encryption_key_32chars!';

type App = Awaited<ReturnType<typeof buildApp>>;

function browserHeaders(cookie: string): Record<string, string> {
  return { cookie, origin: ORIGIN };
}

async function registerVerifiedUser(app: App, email: string) {
  const password = 'Round9StrongPass1!';
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Round9 User', password }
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

type Owner = Awaited<ReturnType<typeof registerVerifiedUser>>;

function urlOf(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
}

async function newApp(kind: 'd1' | 'memory' = 'd1') {
  const repo: PlatformRepository =
    kind === 'd1' ? new D1PlatformRepository(createSqliteD1Adapter().db) : new MemoryPlatformRepository();
  const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
  onTestFinished(async () => {
    vi.restoreAllMocks();
    await app.close();
  });
  return { repo, app };
}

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
      id: 'vid_r9',
      type: 'VIDEO',
      url: 'https://cdn.example.com/r9.mp4',
      thumbnailUrl: 'https://cdn.example.com/r9-cover.jpg',
      customThumbnail: true
    }
  ],
  notes: ''
});

async function connect(
  repo: PlatformRepository,
  owner: Owner,
  network: NetworkKey,
  accountId: string,
  accessToken: string | null
) {
  const seed = (await repo.getUserById(owner.userId))!;
  seed.workspace.brands[0].connections[network].connected = true;
  seed.workspace.brands[0].connections[network].accountId = accountId;
  await repo.saveUser(seed);
  if (accessToken) {
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network,
      accessToken,
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId,
      accountHandle: `@${accountId}`,
      updatedAt: new Date().toISOString()
    });
  }
}

async function addPosts(repo: PlatformRepository, owner: Owner, posts: PlannerPost[], trash: PlannerPost[] = []) {
  const seed = (await repo.getUserById(owner.userId))!;
  seed.workspace.plannerPosts.push(...posts);
  seed.workspace.deletedPosts.push(...trash.map((p) => ({ ...p, deletedAt: new Date().toISOString() })));
  await repo.saveUser(seed);
}

async function seedImportedCampaign(repo: PlatformRepository, owner: Owner, externalId: string) {
  const adId = `meta-${owner.blogId}-${externalId}`;
  const seed = (await repo.getUserById(owner.userId))!;
  seed.workspace.user.approvedMcpScopes = ['mcp:brands:read', 'mcp:ads:read', 'mcp:ads:write'];
  seed.workspace.adCampaigns.push({
    id: adId,
    blogId: owner.blogId,
    platform: 'metaAds',
    externalId,
    source: 'imported',
    name: 'Round 9 Campaign',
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
    accessToken: 'ads_tok_r9',
    refreshToken: null,
    expiresAt: null,
    accountId: 'act_r9',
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

/** Leaves one status marker on the campaign: Meta confirmed PAUSED, every completion save failed. */
async function strandStatusMarker(app: App, repo: PlatformRepository, owner: Owner, adId: string, externalId: string) {
  const queued = await mcpCall(app, owner, 1, 'request_ad_campaign_approval', { campaignId: adId, nextStatus: 'PAUSED' });
  const approve = await app.inject({
    method: 'PATCH',
    url: `/api/v2/tasks/${queued.taskId as string}`,
    headers: browserHeaders(owner.cookie),
    payload: { status: 'APPROVED' }
  });
  expect(approve.statusCode).toBe(200);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
    urlOf(input).includes(externalId) && init?.method === 'POST'
      ? Response.json({ success: true })
      : new Response('{}', { status: 500 })
  );
  const saveNormally = repo.saveUser.bind(repo);
  vi.spyOn(repo, 'saveUser').mockImplementation(async (user, options) => {
    if (user.workspace.adCampaigns.find((c) => c.id === adId)?.status === 'PAUSED') {
      throw new Error('Simulated storage outage on the completion save');
    }
    await saveNormally(user, options);
  });
  const stranded = await app.inject({
    method: 'PATCH',
    url: `/api/v2/advertising/campaigns/${adId}`,
    headers: owner.bearer,
    payload: { status: 'PAUSED' }
  });
  vi.restoreAllMocks();
  expect(stranded.statusCode).toBe(500);
  const campaign = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find((c) => c.id === adId)!;
  expect(campaign.status).toBe('ACTIVE');
  expect(campaign.activeStatusOps).toHaveLength(1);
}

describe('PR #241 CodeRabbit review of 410ea11 (round 9 follow-ups)', { timeout: 30000 }, () => {
  it('R9 [productionCore:5901]: an operator reconcile does not save a Meta read that is older than an update which completed while it was reading', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r9-reconcile-race@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'r9_race');
    await strandStatusMarker(app, repo, owner, adId, 'r9_race');

    // Meta holds PAUSED (the stranded write). The operator's first read returns that; before the
    // response is handled, a signed-in update re-activates the campaign, records it and removes
    // its own marker.
    let liveStatus: 'ACTIVE' | 'PAUSED' = 'PAUSED';
    let operatorReads = 0;
    let insideUpdate = false;
    let updateStatus = 0;
    let storedAfterUpdate = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (!url.includes('r9_race')) return new Response('{}', { status: 500 });
      if (init?.method === 'POST') {
        liveStatus = 'ACTIVE';
        return Response.json({ success: true });
      }
      const body = () => Response.json({ id: 'r9_race', status: liveStatus, effective_status: liveStatus, daily_budget: '5000000' });
      if (insideUpdate) return body();
      operatorReads += 1;
      if (operatorReads > 1) return body();
      const staleRead = body();
      insideUpdate = true;
      const update = await app.inject({
        method: 'PATCH',
        url: `/api/v2/advertising/campaigns/${adId}`,
        headers: browserHeaders(owner.cookie),
        payload: { status: 'ACTIVE' }
      });
      insideUpdate = false;
      updateStatus = update.statusCode;
      const stored = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find((c) => c.id === adId)!;
      storedAfterUpdate = `${stored.status}/${(stored.activeStatusOps ?? []).length}`;
      return staleRead;
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/v2/advertising/campaigns/${adId}/reconcile-operations`,
      headers: browserHeaders(owner.cookie)
    });
    vi.restoreAllMocks();
    expect(updateStatus).toBe(200);
    // The update finished with ACTIVE stored and only the stranded marker left.
    expect(storedAfterUpdate).toBe('ACTIVE/1');
    expect(res.statusCode).toBe(200);
    // The stale PAUSED read was not applied: the reconcile read Meta again.
    const campaign = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find((c) => c.id === adId)!;
    expect(campaign.status).toBe('ACTIVE');
    expect(operatorReads).toBe(2);
    expect(campaign.activeStatusOps).toEqual([]);
    expect(campaign.statusOverlapDetected).toBe(false);
    expect(res.json().clearedMarkers).toBe(1);
  });

  it('R9 [productionCore:5901]: an update already in flight when the reconcile starts, which records the previously stored value while the reconcile is reading, is not overwritten', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r9-reconcile-aba@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'r9_aba');
    await strandStatusMarker(app, repo, owner, adId, 'r9_aba');
    // Stored ACTIVE, Meta PAUSED (stranded write). Update B (to ACTIVE) is waiting on Meta.
    let liveStatus: 'ACTIVE' | 'PAUSED' = 'PAUSED';
    let signalInFlight!: () => void;
    const inFlight = new Promise<void>((resolve) => { signalInFlight = resolve; });
    let releaseUpdate!: () => void;
    const updateGate = new Promise<void>((resolve) => { releaseUpdate = resolve; });
    let updatePromise!: Promise<{ statusCode: number }>;
    let waitingForUpdate = false;
    let operatorReads = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (!url.includes('r9_aba')) return new Response('{}', { status: 500 });
      const body = () => Response.json({ id: 'r9_aba', status: liveStatus, effective_status: liveStatus, daily_budget: '5000000' });
      if (init?.method === 'POST') {
        signalInFlight();
        await updateGate;
        liveStatus = 'ACTIVE';
        return Response.json({ success: true });
      }
      if (waitingForUpdate) return body();
      operatorReads += 1;
      if (operatorReads > 1) return body();
      // The operator's first read is taken before B's write lands; B then finishes completely.
      const staleRead = body();
      waitingForUpdate = true;
      releaseUpdate();
      await updatePromise;
      waitingForUpdate = false;
      return staleRead;
    });
    updatePromise = app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'ACTIVE' }
    });
    await inFlight;
    const res = await app.inject({
      method: 'POST',
      url: `/api/v2/advertising/campaigns/${adId}/reconcile-operations`,
      headers: browserHeaders(owner.cookie)
    });
    const update = await updatePromise;
    vi.restoreAllMocks();
    expect(update.statusCode).toBe(200);
    expect(res.statusCode).toBe(200);
    const campaign = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find((c) => c.id === adId)!;
    // Meta is ACTIVE; the PAUSED read from before B's write was not applied.
    expect(campaign.status).toBe('ACTIVE');
    expect(operatorReads).toBe(2);
    expect(campaign.activeStatusOps).toEqual([]);
  });

  it('R9 [productionCore:5901]: a reconcile that keeps being overtaken stops after a bounded number of reads and leaves the marker', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r9-reconcile-bound@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'r9_bound');
    await strandStatusMarker(app, repo, owner, adId, 'r9_bound');
    let reads = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (!urlOf(input).includes('r9_bound')) return new Response('{}', { status: 500 });
      reads += 1;
      // Another update is recorded during every read (the MCP completion path stamps a generation).
      const user = (await repo.getUserById(owner.userId))!;
      user.workspace.adCampaigns.find((c) => c.id === adId)!.statusOpGeneration = `adgen_test_${reads}`;
      await repo.saveUser(user);
      return Response.json({ id: 'r9_bound', status: 'PAUSED', effective_status: 'PAUSED', daily_budget: '5000000' });
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/v2/advertising/campaigns/${adId}/reconcile-operations`,
      headers: browserHeaders(owner.cookie)
    });
    vi.restoreAllMocks();
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('CAMPAIGN_UPDATE_IN_PROGRESS');
    expect(reads).toBe(3);
    const campaign = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find((c) => c.id === adId)!;
    expect(campaign.status).toBe('ACTIVE');
    expect(campaign.activeStatusOps).toHaveLength(1);
  });

  it('R9 [productionExtras:2314]: Trash restore reads an earlier account\'s confirmed delivery kept under another account\'s result on a revision record', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r9-restore-history@voution.test');
    // The brand publishes to account A again; B was connected in between.
    await connect(repo, owner, 'threads', 'th_A', null);
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const plain = (id: string): PlannerPost => ({ ...coverPost(owner.blogId, id, futureIso), media: [] });
    const digest = await computePlannerContentRevision(plain('x'));
    const on = (accountId: string, extra: Partial<PostDeliveryResult> = {}): PostDeliveryResult => ({
      network: 'threads', status: 'PUBLISHED', detail: `Posted on ${accountId}`, attemptedAt: futureIso,
      contentRevision: digest, providerPostId: `post_${accountId}`, accountId, ...extra
    });
    const cover = (id: string) => coverPost(owner.blogId, id, futureIso);
    const legacy = await computeLegacyPlannerContentRevision(cover('x'));
    await addPosts(repo, owner, [], [
      { ...plain('removed'), deliveryResults: [on('fb', { network: 'facebook' })] },
      { ...plain('removed-rev-old'), deliveryResults: [on('fb', { network: 'facebook' })] },
      // A's confirmed delivery sits under B's result on the archived record.
      plain('pln_r9_nested'),
      { ...plain('pln_r9_nested-rev-abcd1234'), status: 'PUBLISHED', deliveryResults: [on('th_B', { supersededAccountReceipts: [on('th_A')] })] },
      // Control: the archive only knows account B.
      plain('pln_r9_only_b'),
      { ...plain('pln_r9_only_b-rev-abcd1234'), status: 'PUBLISHED', deliveryResults: [on('th_B')] },
      // Control: A's history is for different content.
      plain('pln_r9_other_content'),
      { ...plain('pln_r9_other_content-rev-abcd1234'), status: 'PUBLISHED', deliveryResults: [on('th_B', { supersededAccountReceipts: [on('th_A', { contentRevision: 'f'.repeat(64) })] })] },
      // Custom cover, A's history predates cover tracking: unverifiable, so held for review.
      cover('pln_r9_legacy_nested'),
      { ...cover('pln_r9_legacy_nested-rev-abcd1234'), status: 'PUBLISHED', deliveryResults: [on('th_B', { supersededAccountReceipts: [on('th_A', { contentRevision: legacy })] })] }
    ]);
    const restore = async (id: string) => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v2/planner/deleted/${id}/restore`,
        headers: browserHeaders(owner.cookie)
      });
      expect(res.statusCode).toBe(200);
      return (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === id)!;
    };
    expect((await restore('removed')).status).toBe('SCHEDULED');
    const nested = await restore('pln_r9_nested');
    expect(nested.status).toBe('PUBLISHED');
    expect(nested.deliveryResults?.map((r) => `${r.network}:${r.accountId}:${r.status}`)).toEqual(['threads:th_A:PUBLISHED']);
    const onlyB = await restore('pln_r9_only_b');
    expect(onlyB.status).toBe('SCHEDULED');
    expect(onlyB.deliveryResults ?? []).toEqual([]);
    expect((await restore('pln_r9_other_content')).status).toBe('SCHEDULED');
    const legacyNested = await restore('pln_r9_legacy_nested');
    expect(legacyNested.status).toBe('DRAFT');
    expect(legacyNested.notes).toContain('predates cover-image tracking');
  });

  it('R9 [socialPublish:449]: an unverified legacy delivery kept as account history on a revision record holds a retry to that account only', async () => {
    const post = coverPost(1, 'pln_r9_hold', new Date().toISOString());
    const legacy = await computeLegacyPlannerContentRevision(post);
    const current = await computePlannerContentRevision(post);
    const legacyOnA: PostDeliveryResult = {
      network: 'threads', status: 'PUBLISHED', detail: 'Before upgrade, account A', attemptedAt: post.scheduledAt,
      accountId: 'account-a', contentRevision: legacy
    };
    const onB: PostDeliveryResult = {
      network: 'threads', status: 'PUBLISHED', detail: 'Posted on account B', attemptedAt: post.scheduledAt,
      accountId: 'account-b', contentRevision: current
    };
    const hold = (records: PlannerPost[], account: string) => resolveLegacyCoverPublishHold({
      post, plannerPosts: records, expectedDestinationAccountIds: { threads: account }
    });
    const archive = (history: PostDeliveryResult[], overrides: Partial<PlannerPost> = {}): PlannerPost => ({
      ...post, id: `${post.id}-rev-abcd1234`, status: 'PUBLISHED',
      deliveryResults: [{ ...onB, supersededAccountReceipts: history }], ...overrides
    });
    // Stamped legacy receipt for A under B's result.
    expect(await hold([archive([legacyOnA])], 'account-a')).toMatchObject({ networks: ['threads'] });
    expect(await hold([archive([legacyOnA])], 'account-b')).toBeNull();
    // Unstamped receipt for A: tied to this content by the archive's own snapshot.
    const unstampedOnA = { ...legacyOnA, contentRevision: undefined };
    expect(await hold([archive([unstampedOnA])], 'account-a')).toMatchObject({ networks: ['threads'] });
    expect(await hold([archive([unstampedOnA])], 'account-b')).toBeNull();
    // The same unstamped receipt on an archive of different content says nothing about this post.
    expect(await hold([archive([unstampedOnA], { text: 'Different text at the time' })], 'account-a')).toBeNull();
    // An archive that only knows account B never holds account A.
    expect(await hold([archive([])], 'account-a')).toBeNull();
  });

  for (const kind of ['d1', 'memory'] as const) {
    it(`R9 [scheduler:431] (${kind}): the unversioned claim release takes the outcome from the committed post`, async () => {
      const { repo, app } = await newApp(kind);
      const owner = await registerVerifiedUser(app, `r9-release-${kind}@voution.test`);
      const dueIso = new Date(Date.now() - 60_000).toISOString();
      const plain = (id: string): PlannerPost => ({ ...coverPost(owner.blogId, id, dueIso), media: [] });
      await addPosts(repo, owner, [plain('pln_r9_draft'), plain('pln_r9_live'), plain('pln_r9_done'), plain('pln_r9_gone')]);
      const claims = new Map<string, string>();
      for (const id of ['pln_r9_draft', 'pln_r9_live', 'pln_r9_done', 'pln_r9_gone']) {
        claims.set(id, (await repo.claimScheduledPost(id, 120))!);
        expect(claims.get(id)).toEqual(expect.any(String));
      }
      // Committed while the rows are claimed (a save keeps claimed rows as they are).
      const user = (await repo.getUserById(owner.userId))!;
      const byId = (id: string) => user.workspace.plannerPosts.find((p) => p.id === id)!;
      byId('pln_r9_draft').status = 'DRAFT';
      byId('pln_r9_done').status = 'PUBLISHED';
      user.workspace.plannerPosts = user.workspace.plannerPosts.filter((p) => p.id !== 'pln_r9_gone');
      await repo.saveUser(user);

      const release = (id: string, token = claims.get(id)!) => repo.releaseScheduledPostClaimFromCommittedPost(id, token);
      expect(await release('pln_r9_draft', 'not-the-claim')).toBeNull();
      expect(await release('pln_r9_draft')).toBe('FAILED');
      expect(await release('pln_r9_live')).toBe('SCHEDULED');
      expect(await release('pln_r9_done')).toBe('PUBLISHED');
      expect(await release('pln_r9_gone')).toBe('FAILED');
      // Only the post that is still scheduled is due again; a second release finds no claim.
      const due = await repo.listDueScheduledPosts(new Date().toISOString(), { onlyUserId: owner.userId });
      expect(due.map((d) => d.postId)).toEqual(['pln_r9_live']);
      expect(await release('pln_r9_draft')).toBeNull();
      expect(await repo.claimScheduledPost('pln_r9_draft', 0)).toBeNull();
      expect(await repo.claimScheduledPost('pln_r9_live', 120)).toEqual(expect.any(String));
    });
  }

  it('R9 [scheduler:431]: a held post whose versioned releases all lose is not put back in the due queue as SCHEDULED', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r9-sched-release@voution.test');
    await connect(repo, owner, 'threads', 'th_1', 'th_tok_1');
    const dueIso = new Date(Date.now() - 60_000).toISOString();
    const post = coverPost(owner.blogId, 'pln_r9_release', dueIso);
    post.deliveryResults = [{
      network: 'threads', status: 'PUBLISHED', detail: 'Published before upgrade', attemptedAt: dueIso,
      contentRevision: await computeLegacyPlannerContentRevision(post), accountId: 'th_1'
    }];
    await addPosts(repo, owner, [post]);
    let providerCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      providerCalls += 1;
      return new Response('{}', { status: 500 });
    });
    const finalize = repo.finalizeScheduledPost.bind(repo);
    let versioned = 0;
    vi.spyOn(repo, 'finalizeScheduledPost').mockImplementation(async (...args) => {
      if (args[0] === post.id && args[4] !== undefined) {
        versioned += 1;
        return false;
      }
      return finalize(...args);
    });
    await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    vi.restoreAllMocks();
    expect(versioned).toBe(3);
    expect(providerCalls).toBe(0);
    const held = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === post.id)!;
    expect(held.status).toBe('DRAFT');
    // The DRAFT post's row is retired: not due on the next tick and not claimable.
    const due = await repo.listDueScheduledPosts(new Date().toISOString(), { onlyUserId: owner.userId });
    expect(due.map((d) => d.postId)).not.toContain(post.id);
    // (A row left in PUBLISHING would be claimable with a zero expiry; a retired row is not.)
    expect(await repo.claimScheduledPost(post.id, 0)).toBeNull();
  });
  // Publisher history: the dispatcher itself must skip a destination whose confirmed delivery of
  // this exact content is only recorded on an archived `-rev-` record (top-level or kept as
  // account history under a later account's result), the same way Trash restore counts it.
  const tgPlain = (blogId: number, id: string, at: string, text = 'Publisher history post'): PlannerPost => ({
    ...coverPost(blogId, id, at), text, networks: ['telegram'], media: []
  });
  const tgReceipt = (accountId: string | undefined, contentRevision: string | undefined, at: string): PostDeliveryResult => ({
    network: 'telegram', status: 'PUBLISHED', detail: `Posted live on ${accountId ?? 'unknown'}`, attemptedAt: at,
    providerPostId: `msg_${accountId ?? 'unknown'}`, ...(accountId ? { accountId, telegramChatId: accountId } : {}),
    ...(contentRevision ? { contentRevision } : {})
  });
  const mockTelegram = () => {
    const sentTo: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (urlOf(input).includes('api.telegram.org')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { chat_id?: string };
        sentTo.push(String(body.chat_id));
        return Response.json({ ok: true, result: { message_id: 4242, chat: { id: body.chat_id } } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    return sentTo;
  };
  const storedPost = async (repo: PlatformRepository, owner: Owner, id: string) =>
    (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === id)!;

  it('R9 [publisher history]: a manual publish does not send again to an account whose confirmed delivery of the same content sits on an archived revision record', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r9-publisher-history-manual@voution.test');
    // Reconnected A -> B -> A; the caption was edited and put back in between, so the active
    // posts carry no receipts and the only record of A's delivery is on the archive.
    await connect(repo, owner, 'telegram', 'chat_A', 'tgbot:123456:r9token');
    const at = new Date(Date.now() + 3600_000).toISOString();
    const post = (id: string, text?: string) => ({ ...tgPlain(owner.blogId, id, at, text), status: 'DRAFT' as const });
    const digest = await computePlannerContentRevision(post('x'));
    const archive = (id: string, deliveryResults: PostDeliveryResult[], over: Partial<PlannerPost> = {}): PlannerPost => ({
      ...post(`${id}-rev-abcd1234`), status: 'PUBLISHED', deliveryResults, ...over
    });
    await addPosts(repo, owner, [
      // A's delivery kept as history under B's result on the archive.
      post('pln_r9_pub_nested'),
      archive('pln_r9_pub_nested', [{ ...tgReceipt('chat_B', digest, at), supersededAccountReceipts: [tgReceipt('chat_A', digest, at)] }]),
      // A's delivery is the archive's own (top-level) receipt.
      post('pln_r9_pub_top'),
      archive('pln_r9_pub_top', [tgReceipt('chat_A', digest, at)]),
      // Control: the archive only knows account B.
      post('pln_r9_pub_only_b'),
      archive('pln_r9_pub_only_b', [tgReceipt('chat_B', digest, at)]),
      // Control: A's archived delivery was for different content.
      post('pln_r9_pub_other'),
      archive('pln_r9_pub_other', [{ ...tgReceipt('chat_B', digest, at), supersededAccountReceipts: [tgReceipt('chat_A', 'f'.repeat(64), at)] }]),
      // Control: an unstamped receipt on an archive whose own snapshot is different content.
      post('pln_r9_pub_unstamped_other'),
      archive('pln_r9_pub_unstamped_other', [tgReceipt('chat_A', undefined, at)], { text: 'Different text at the time' }),
      // Unknown account on the archive counts as the same account, as on the active post.
      post('pln_r9_pub_unknown'),
      archive('pln_r9_pub_unknown', [tgReceipt(undefined, digest, at)]),
      // Unknown-account history is not history (cannot be told apart), so it is not read.
      post('pln_r9_pub_unknown_hist'),
      archive('pln_r9_pub_unknown_hist', [{ ...tgReceipt('chat_B', digest, at), supersededAccountReceipts: [tgReceipt(undefined, digest, at)] }])
    ]);
    const sentTo = mockTelegram();
    const publish = async (id: string) => {
      sentTo.length = 0;
      const res = await app.inject({
        method: 'PATCH', url: `/api/v2/planner/posts/${id}`, headers: browserHeaders(owner.cookie), payload: { status: 'PUBLISHED' }
      });
      expect(res.statusCode).toBe(200);
      return { sent: [...sentTo], post: await storedPost(repo, owner, id) };
    };

    const nested = await publish('pln_r9_pub_nested');
    expect(nested.sent).toEqual([]);
    expect(nested.post.status).toBe('PUBLISHED');
    expect(nested.post.deliveryResults?.[0]).toMatchObject({ network: 'telegram', status: 'PUBLISHED', accountId: 'chat_A', providerPostId: 'msg_chat_A' });
    // B's archived delivery is kept as history on the receipt that now speaks for the destination.
    expect(nested.post.deliveryResults?.[0].supersededAccountReceipts?.map((h) => h.accountId)).toEqual(['chat_B']);

    const top = await publish('pln_r9_pub_top');
    expect(top.sent).toEqual([]);
    expect(top.post.deliveryResults?.[0]).toMatchObject({ status: 'PUBLISHED', accountId: 'chat_A', providerPostId: 'msg_chat_A' });

    expect((await publish('pln_r9_pub_only_b')).sent).toEqual(['chat_A']);
    expect((await publish('pln_r9_pub_other')).sent).toEqual(['chat_A']);
    expect((await publish('pln_r9_pub_unstamped_other')).sent).toEqual(['chat_A']);

    const unknown = await publish('pln_r9_pub_unknown');
    expect(unknown.sent).toEqual([]);
    expect(unknown.post.deliveryResults?.[0]).toMatchObject({ status: 'PUBLISHED', providerPostId: 'msg_unknown' });
    expect((await publish('pln_r9_pub_unknown_hist')).sent).toEqual(['chat_A']);
  });

  it('R9 [publisher history]: the scheduler does not send again to an account whose confirmed delivery of the same content sits on an archived revision record, in the planner or in Trash', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r9-publisher-history-sched@voution.test');
    await connect(repo, owner, 'telegram', 'chat_A', 'tgbot:123456:r9token');
    const dueIso = new Date(Date.now() - 60_000).toISOString();
    const post = (id: string) => tgPlain(owner.blogId, id, dueIso);
    const digest = await computePlannerContentRevision(post('x'));
    const nestedArchive = (id: string): PlannerPost => ({
      ...post(`${id}-rev-abcd1234`), status: 'PUBLISHED',
      deliveryResults: [{ ...tgReceipt('chat_B', digest, dueIso), supersededAccountReceipts: [tgReceipt('chat_A', digest, dueIso)] }]
    });
    await addPosts(
      repo, owner,
      [post('pln_r9_sched_nested'), nestedArchive('pln_r9_sched_nested'), post('pln_r9_sched_trashed_archive'),
        post('pln_r9_sched_only_b'),
        { ...post('pln_r9_sched_only_b-rev-abcd1234'), status: 'PUBLISHED', deliveryResults: [tgReceipt('chat_B', digest, dueIso)] }],
      [nestedArchive('pln_r9_sched_trashed_archive')]
    );
    const sentTo = mockTelegram();
    await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    vi.restoreAllMocks();
    // Only the control (archive knows account B only) reaches Telegram.
    expect(sentTo).toEqual(['chat_A']);
    for (const id of ['pln_r9_sched_nested', 'pln_r9_sched_trashed_archive']) {
      const stored = await storedPost(repo, owner, id);
      expect(stored.status).toBe('PUBLISHED');
      expect(stored.deliveryResults?.[0]).toMatchObject({ status: 'PUBLISHED', accountId: 'chat_A', providerPostId: 'msg_chat_A' });
    }
    expect((await storedPost(repo, owner, 'pln_r9_sched_only_b')).deliveryResults?.[0]).toMatchObject({ status: 'PUBLISHED', accountId: 'chat_A', providerPostId: '4242' });
  });

  it('R9 [publisher history]: an approved MCP publish does not send again to an account whose confirmed delivery of the same content sits on an archived revision record', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r9-publisher-history-mcp@voution.test');
    await connect(repo, owner, 'telegram', 'chat_A', 'tgbot:123456:r9token');
    const dueIso = new Date(Date.now() - 60_000).toISOString();
    const post = (id: string): PlannerPost => ({ ...tgPlain(owner.blogId, id, dueIso), status: 'DRAFT' });
    const digest = await computePlannerContentRevision(post('x'));
    const seed = (await repo.getUserById(owner.userId))!;
    seed.workspace.user.approvedMcpScopes = ['mcp:brands:read', 'mcp:planner:publish'];
    await repo.saveUser(seed);
    await addPosts(repo, owner, [
      post('pln_r9_mcp_nested'),
      {
        ...post('pln_r9_mcp_nested-rev-abcd1234'), status: 'PUBLISHED',
        deliveryResults: [{ ...tgReceipt('chat_B', digest, dueIso), supersededAccountReceipts: [tgReceipt('chat_A', digest, dueIso)] }]
      },
      post('pln_r9_mcp_only_b'),
      { ...post('pln_r9_mcp_only_b-rev-abcd1234'), status: 'PUBLISHED', deliveryResults: [tgReceipt('chat_B', digest, dueIso)] }
    ]);
    const sentTo = mockTelegram();
    const approveAndExecute = async (postId: string, rpcId: number) => {
      const queued = await mcpCall(app, owner, rpcId, 'request_publish_approval', { blogId: owner.blogId, postId });
      expect(typeof queued.taskId).toBe('string');
      const approved = await app.inject({
        method: 'PATCH', url: `/api/v2/tasks/${queued.taskId as string}`, headers: browserHeaders(owner.cookie), payload: { status: 'APPROVED' }
      });
      expect(approved.statusCode).toBe(200);
      sentTo.length = 0;
      await mcpCall(app, owner, rpcId + 1, 'execute_approved_action', { taskId: queued.taskId });
      return { sent: [...sentTo], post: await storedPost(repo, owner, postId) };
    };
    const nested = await approveAndExecute('pln_r9_mcp_nested', 1);
    expect(nested.sent).toEqual([]);
    expect(nested.post.status).toBe('PUBLISHED');
    expect(nested.post.deliveryResults?.[0]).toMatchObject({ status: 'PUBLISHED', accountId: 'chat_A', providerPostId: 'msg_chat_A' });
    // Control: the archive only knows account B, so account A is sent.
    const onlyB = await approveAndExecute('pln_r9_mcp_only_b', 3);
    expect(onlyB.sent).toEqual(['chat_A']);
    expect(onlyB.post.status).toBe('PUBLISHED');
  });

  it('R9 [publisher history]: a current-cover delivery on a revision record clears the legacy-cover hold for that account only, and pre-upgrade archive receipts stay with the hold', async () => {
    const post = coverPost(1, 'pln_r9_pub_cover', new Date().toISOString());
    const legacy = await computeLegacyPlannerContentRevision(post);
    const current = await computePlannerContentRevision(post);
    const on = (accountId: string, contentRevision: string | undefined): PostDeliveryResult => ({
      network: 'threads', status: 'PUBLISHED', detail: `Posted on ${accountId}`, attemptedAt: post.scheduledAt, accountId,
      ...(contentRevision ? { contentRevision } : {})
    });
    const held: PlannerPost = { ...post, deliveryResults: [on('account-a', legacy)] };
    const archive = (deliveryResults: PostDeliveryResult[]): PlannerPost => ({
      ...post, id: `${post.id}-rev-abcd1234`, status: 'PUBLISHED', deliveryResults
    });
    const hold = (records: PlannerPost[]) => resolveLegacyCoverPublishHold({
      post: held, plannerPosts: records, expectedDestinationAccountIds: { threads: 'account-a' }
    });
    expect(await hold([])).toMatchObject({ networks: ['threads'] });
    // The publisher skips account A on this evidence, so the hold is cleared.
    expect(await hold([archive([on('account-a', current)])])).toBeNull();
    expect(await hold([archive([{ ...on('account-b', current), supersededAccountReceipts: [on('account-a', current)] }])])).toBeNull();
    // A current-cover delivery to another account says nothing about account A.
    expect(await hold([archive([on('account-b', current)])])).toMatchObject({ networks: ['threads'] });
    // Pre-upgrade and unstamped archive receipts on a custom-cover post are never read as proof.
    expect(await findArchivedReceiptsForCurrentContent({ post, plannerPosts: [archive([on('account-a', legacy)]), archive([on('account-a', undefined)])] })).toEqual([]);
    expect((await findArchivedReceiptsForCurrentContent({ post, plannerPosts: [archive([on('account-a', current)])] })).map((r) => r.accountId)).toEqual(['account-a']);
  });

  it.each(['REST', 'MCP'])('keeps an ambiguous %s write recoverable after concurrent reconciliation', async (mode) => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'ambiguous@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'ambiguous');
    const queued = await mcpCall(app, owner, 1, 'request_ad_campaign_approval', { campaignId: adId, nextStatus: 'PAUSED' });
    const taskId = queued.taskId as string;
    const approval = await app.inject({
      method: 'PATCH', url: `/api/v2/tasks/${taskId}`, headers: browserHeaders(owner.cookie), payload: { status: 'APPROVED' }
    });
    expect(approval.statusCode).toBe(200);
    const reconcile = () => app.inject({
      method: 'POST', url: `/api/v2/advertising/campaigns/${adId}/reconcile-operations`, headers: browserHeaders(owner.cookie)
    });
    const load = async () => (await repo.getUserById(owner.userId))!.workspace;
    let live = 'ACTIVE';
    let cleared = 0;
    let generation: string | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (init?.method !== 'POST') return Response.json({ status: live });
      cleared = (await reconcile()).json().clearedMarkers;
      generation = (await load()).adCampaigns.find((c) => c.id === adId)?.statusOpGeneration;
      live = 'PAUSED';
      return new Response('', { status: 502 });
    });
    if (mode === 'REST') {
      const response = await app.inject({
        method: 'PATCH', url: `/api/v2/advertising/campaigns/${adId}`, headers: owner.bearer, payload: { status: 'PAUSED' }
      });
      expect(response.statusCode).toBe(502);
    } else {
      expect((await mcpCall(app, owner, 2, 'execute_approved_action', { taskId })).ok).toBe(false);
    }
    expect(cleared).toBe(1);
    const state = await load();
    const campaign = state.adCampaigns.find((c) => c.id === adId)!;
    expect(campaign.activeStatusOps).toHaveLength(1);
    expect(campaign.statusOpGeneration).not.toBe(generation);
    expect(state.reviewTasks.find((t) => t.id === taskId)?.consumedAt).toBeTruthy();
    vi.spyOn(repo, 'getOAuthCredential').mockRejectedValueOnce(new Error('Credential unavailable'));
    const failed = await reconcile();
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({ code: 'PROVIDER_RECONCILIATION_FAILED', providerManageUrl: expect.any(String) });
    const fixed = await reconcile();
    expect(fixed.json()).toMatchObject({ clearedMarkers: 1, data: { status: 'PAUSED' } });
    expect((await load()).reviewTasks.find((t) => t.id === taskId)?.consumedAt).toBeTruthy();
    vi.restoreAllMocks();
  });

  it('preserves newer campaign fields and markers across a stale Meta sync', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'sync-race@voution.test');
    const id = await seedImportedCampaign(repo, owner, 'race');
    const workspace = (await repo.getUserById(owner.userId))!.workspace;
    const scratch = structuredClone(workspace);
    const baseline = structuredClone(workspace.adCampaigns);
    const live = workspace.adCampaigns.find((c) => c.id === id)!;
    Object.assign(live, { status: 'PAUSED', statusOpGeneration: 'new', activeStatusOps: ['pending'], dailyBudget: 123 });
    mergeSyncedBrandState(workspace, scratch, owner.blogId, ['metaAds'], baseline);
    expect(workspace.adCampaigns.find((c) => c.id === id)).toMatchObject({ status: 'PAUSED', dailyBudget: 123 });
    scratch.adCampaigns.find((c) => c.id === id)!.metricsAsOf = new Date().toISOString();
    mergeSyncedBrandState(workspace, scratch, owner.blogId, ['metaAds'], baseline);
    expect(workspace.adCampaigns.find((c) => c.id === id)).toMatchObject({
      status: 'PAUSED', statusOpGeneration: 'new', activeStatusOps: ['pending'], dailyBudget: 123
    });
  });

  it('distinguishes a removed custom cover from a genuinely coverless archive', async () => {
    const covered = coverPost(1, 'old-rev-one', new Date().toISOString());
    const post: PlannerPost = { ...covered, id: 'old', media: [{ type: 'VIDEO', id: 'vid_r9', url: covered.media[0].url }] };
    covered.deliveryResults = [{
      network: 'threads', status: 'PUBLISHED', attemptedAt: covered.scheduledAt,
      detail: 'Legacy delivery', contentRevision: await computeLegacyPlannerContentRevision(covered)
    }];
    const input = { post, plannerPosts: [covered] };
    expect(await findArchivedReceiptsForCurrentContent(input)).toEqual([]);
    expect(await resolveLegacyCoverPublishHold(input)).toMatchObject({ networks: ['threads'] });
    covered.media = post.media;
    expect(await findArchivedReceiptsForCurrentContent(input)).toHaveLength(1);
    expect(await resolveLegacyCoverPublishHold(input)).toBeNull();
  });

  it('requires the approved pin and updates only the thumbnail when a reused video changed', async () => {
    mockPublicHttps();
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'thumbnail@voution.test');
    await connect(repo, owner, 'youtube', 'channel', 'yt-token');
    const workspace = (await repo.getUserById(owner.userId))!.workspace;
    const post = coverPost(owner.blogId, 'video', '2025-01-01T00:00:00Z');
    post.networks = ['youtube'];
    for (const [index, url] of [post.media[0].thumbnailUrl, 'https://cdn.example.com/other.jpg'].entries()) {
      const record = { ...post, id: `video-rev-${index}`, media: [{ ...post.media[0], thumbnailUrl: url }] };
      record.deliveryResults = [{
        network: 'youtube', status: 'PUBLISHED', providerPostId: 'same-id', accountId: 'channel',
        detail: 'custom thumbnail applied', attemptedAt: `2025-01-0${index + 1}T00:00:00Z`,
        contentRevision: await computePlannerContentRevision(record)
      }];
      workspace.plannerPosts.push(record);
    }
    const publish = (pin?: string) => publishPostToConnectedNetworks({
      repo, workspace, post: structuredClone(post), requirePinnedDestinationAccounts: true,
      expectedDestinationAccountIds: { youtube: pin }
    });
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response('image', { headers: { 'Content-Type': 'image/jpeg' } }));
    expect((await publish()).deliveryResults[0].status).toBe('FAILED');
    expect(fetcher).not.toHaveBeenCalled();
    const result = await publish('channel');
    expect(result.deliveryResults[0]).toMatchObject({ status: 'PUBLISHED', providerPostId: 'same-id' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(urlOf(fetcher.mock.calls[1][0])).toContain('thumbnails/set?videoId=same-id');
    post.deliveryResults = result.deliveryResults;
    expect((await publish('channel')).summaryNote).toContain('already published');
    expect(fetcher).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it('archives account history even when the last attempt failed', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'archive-history@voution.test');
    await connect(repo, owner, 'telegram', 'B', null);
    const post = tgPlain(owner.blogId, 'history-only', new Date(Date.now() + 3600_000).toISOString());
    const digest = await computePlannerContentRevision(post);
    post.deliveryResults = [{
      ...tgReceipt('B', digest, post.scheduledAt), status: 'FAILED',
      supersededAccountReceipts: [tgReceipt('A', digest, post.scheduledAt)]
    }];
    await addPosts(repo, owner, [post]);
    const edit = await app.inject({
      method: 'PATCH', url: `/api/v2/planner/posts/${post.id}`, headers: browserHeaders(owner.cookie),
      payload: { text: 'Another caption', status: 'DRAFT' }
    });
    expect(edit.statusCode).toBe(200);
    const posts = (await repo.getUserById(owner.userId))!.workspace.plannerPosts;
    expect(posts.find((p) => p.id.startsWith('history-only-rev-'))?.deliveryResults)
      .toEqual([expect.objectContaining({ status: 'PUBLISHED', accountId: 'A', contentRevision: digest })]);
  });
});
