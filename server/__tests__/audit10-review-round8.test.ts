import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildApp } from '../app.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import {
  computeLegacyPlannerContentRevision,
  computePlannerContentRevision
} from '../services/plannerRevision.js';
import { resolveLegacyCoverPublishHold } from '../services/socialPublish.js';
import { indexTaggedPublications } from '../services/tagTrackers.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { EvolutionPostRow, NetworkKey, PlannerPost, PostDeliveryResult } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { installVerificationTokenCapture, verifyAndIssueTestApiToken } from './testBrowserApp.js';

installVerificationTokenCapture();

const ORIGIN = 'http://127.0.0.1:4000';
const ENC_KEY = 'audit10_round8_encryption_key_32chars!';

type App = Awaited<ReturnType<typeof buildApp>>;

function browserHeaders(cookie: string): Record<string, string> {
  return { cookie, origin: ORIGIN };
}

async function registerVerifiedUser(app: App, email: string) {
  const password = 'Round8StrongPass1!';
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Round8 User', password }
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

async function newApp() {
  const { db } = createSqliteD1Adapter();
  const repo = new D1PlatformRepository(db);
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
      id: 'vid_r8',
      type: 'VIDEO',
      url: 'https://cdn.example.com/r8.mp4',
      thumbnailUrl: 'https://cdn.example.com/r8-cover.jpg',
      customThumbnail: true
    }
  ],
  notes: ''
});

async function connect(
  repo: D1PlatformRepository,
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

async function addPosts(repo: D1PlatformRepository, owner: Owner, posts: PlannerPost[], trash: PlannerPost[] = []) {
  const seed = (await repo.getUserById(owner.userId))!;
  seed.workspace.plannerPosts.push(...posts);
  seed.workspace.deletedPosts.push(...trash.map((p) => ({ ...p, deletedAt: new Date().toISOString() })));
  await repo.saveUser(seed);
}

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
    name: 'Round 8 Campaign',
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
    accessToken: 'ads_tok_r8',
    refreshToken: null,
    expiresAt: null,
    accountId: 'act_r8',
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

describe('PR #241 CodeRabbit review of f30861e (round 8 follow-ups)', { timeout: 30000 }, () => {
  it('R8 [scheduler:415]: a held post whose versioned claim release keeps losing to newer saves is released instead of staying PUBLISHING', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-sched-release@voution.test');
    await connect(repo, owner, 'threads', 'th_1', 'th_tok_1');
    const dueIso = new Date(Date.now() - 60_000).toISOString();
    const post = coverPost(owner.blogId, 'pln_r8_release', dueIso);
    post.deliveryResults = [{
      network: 'threads', status: 'PUBLISHED', detail: 'Published before upgrade', attemptedAt: dueIso,
      contentRevision: await computeLegacyPlannerContentRevision(post), accountId: 'th_1'
    }];
    await addPosts(repo, owner, [post]);
    // Queue it through the normal save path.
    const queuedBefore = await repo.listDueScheduledPosts(new Date().toISOString(), { onlyUserId: owner.userId });
    expect(queuedBefore.map((d) => d.postId)).toContain(post.id);

    let providerCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      providerCalls += 1;
      return new Response('{}', { status: 500 });
    });
    // Every release that is tied to a workspace version loses, as if a save landed each time.
    const finalize = repo.finalizeScheduledPost.bind(repo);
    const versioned: unknown[] = [];
    vi.spyOn(repo, 'finalizeScheduledPost').mockImplementation(async (...args) => {
      if (args[0] === post.id && args[4] !== undefined) {
        versioned.push(args[4]);
        return false;
      }
      return finalize(...args);
    });
    await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    vi.restoreAllMocks();
    expect(versioned.length).toBe(3);
    expect(providerCalls).toBe(0);

    const held = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === post.id)!;
    expect(held.status).toBe('DRAFT');
    // The claim is given back right away (on f30861e the row stays PUBLISHING until the 120 s
    // expiry). Since round 9 the release follows the committed post: a post held as DRAFT has its
    // row retired, so it is neither due nor claimable, not even as an expired claim (a row still
    // in PUBLISHING would be claimable with a zero expiry).
    expect(await repo.claimScheduledPost(post.id, 0)).toBeNull();
    const dueAfter = await repo.listDueScheduledPosts(new Date().toISOString(), { onlyUserId: owner.userId });
    expect(dueAfter.map((d) => d.postId)).not.toContain(post.id);
  });

  it('R8 [productionCore:4017]: the planner list reports the same holds when revision records are indexed once per request', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-list-holds@voution.test');
    await connect(repo, owner, 'threads', 'th_1', null);
    const at = new Date(Date.now() + 3600_000).toISOString();
    const unstamped: PostDeliveryResult = {
      network: 'threads', status: 'PUBLISHED', detail: 'Earlier delivery', attemptedAt: at
    };
    await addPosts(
      repo,
      owner,
      [
        { ...coverPost(owner.blogId, 'pln_r8_a', at), status: 'DRAFT' },
        { ...coverPost(owner.blogId, 'pln_r8_a-rev-11111111', at), status: 'DRAFT' },
        { ...coverPost(owner.blogId, 'pln_r8_b', at), status: 'DRAFT' },
        { ...coverPost(owner.blogId, 'pln_r8_c', at), status: 'DRAFT' },
        // Active revision record of b.
        { ...coverPost(owner.blogId, 'pln_r8_b-rev-22222222', at), status: 'PUBLISHED', deliveryResults: [unstamped] }
      ],
      [
        // Trash record that belongs to "pln_r8_a-rev-11111111" and, by the same prefix rule, to "pln_r8_a".
        { ...coverPost(owner.blogId, 'pln_r8_a-rev-11111111-rev-33333333', at), status: 'PUBLISHED', deliveryResults: [unstamped] }
      ]
    );
    const res = await app.inject({
      method: 'GET',
      url: `/api/v2/planner/posts?blogId=${owner.blogId}`,
      headers: browserHeaders(owner.cookie)
    });
    expect(res.statusCode).toBe(200);
    const listed = res.json().data as Array<PlannerPost & { publishHold?: { code: string; networks: string[] } }>;
    const holdOf = (id: string) => listed.find((p) => p.id === id)?.publishHold?.networks ?? null;
    expect(holdOf('pln_r8_a')).toEqual(['threads']);
    expect(holdOf('pln_r8_a-rev-11111111')).toEqual(['threads']);
    expect(holdOf('pln_r8_b')).toEqual(['threads']);
    expect(holdOf('pln_r8_c')).toBeNull();
  });

  it('R8 [productionCore:4330]: an unstamped cover receipt archived by a failed edit-and-publish still holds the original content', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-archive-stamp@voution.test');
    await connect(repo, owner, 'threads', 'th_1', 'th_tok_1');
    const at = new Date(Date.now() - 60_000).toISOString();
    const post: PlannerPost = {
      ...coverPost(owner.blogId, 'pln_r8_archive', at),
      status: 'FAILED',
      deliveryResults: [{
        network: 'threads', status: 'PUBLISHED', detail: 'Published before receipts carried a revision',
        attemptedAt: at, providerPostId: 'th_old', accountId: 'th_1', acceptedParts: ['text']
      }]
    };
    const original = post.text;
    await addPosts(repo, owner, [post]);

    let threadsCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (urlOf(input).includes('graph.threads.net')) threadsCalls += 1;
      return new Response(JSON.stringify({ error: { message: 'provider down' } }), {
        status: 500, headers: { 'Content-Type': 'application/json' }
      });
    });
    const publish = (text: string) => app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${post.id}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'PUBLISHED', text }
    });

    // Unchanged content is held.
    const first = await publish(original);
    expect(first.statusCode).toBe(409);
    expect(first.json().code).toBe('UNVERIFIED_LEGACY_COVER_RECEIPT');

    // A new caption is a new revision: it is attempted and fails at the provider.
    await publish('Caption Y that fails at the provider');
    expect(threadsCalls).toBeGreaterThan(0);
    const afterFail = (await repo.getUserById(owner.userId))!;
    const archived = [...afterFail.workspace.plannerPosts, ...afterFail.workspace.deletedPosts].filter((p) =>
      p.id.startsWith(`${post.id}-rev-`)
    );
    expect(archived).toHaveLength(1);
    // The archived receipt is not given a cover-aware digest it never had.
    expect(archived[0].deliveryResults?.[0].contentRevision).toBeUndefined();

    // Restoring the original caption must be held again, not treated as "already published".
    threadsCalls = 0;
    const back = await publish(original);
    expect(back.statusCode).toBe(409);
    expect(back.json().code).toBe('UNVERIFIED_LEGACY_COVER_RECEIPT');
    expect(threadsCalls).toBe(0);
    const stored = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === post.id)!;
    expect(stored.status).not.toBe('PUBLISHED');
  });

  it('R8 [productionCore:4330]: editing a custom-cover post archives its unstamped receipt unstamped, and stamps it when the post has no cover', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-archive-edit@voution.test');
    await connect(repo, owner, 'threads', 'th_1', null);
    const at = new Date(Date.now() + 3600_000).toISOString();
    const receipt: PostDeliveryResult = {
      network: 'threads', status: 'PUBLISHED', detail: 'Earlier delivery', attemptedAt: at, accountId: 'th_1'
    };
    await addPosts(repo, owner, [
      { ...coverPost(owner.blogId, 'pln_r8_edit_cover', at), status: 'DRAFT', deliveryResults: [receipt] },
      { ...coverPost(owner.blogId, 'pln_r8_edit_plain', at), status: 'DRAFT', media: [], deliveryResults: [receipt] }
    ]);
    for (const id of ['pln_r8_edit_cover', 'pln_r8_edit_plain']) {
      const edit = await app.inject({
        method: 'PATCH',
        url: `/api/v2/planner/posts/${id}`,
        headers: browserHeaders(owner.cookie),
        payload: { text: 'Edited caption' }
      });
      expect(edit.statusCode).toBe(200);
    }
    const after = (await repo.getUserById(owner.userId))!;
    const records = [...after.workspace.plannerPosts, ...after.workspace.deletedPosts];
    const archiveOf = (id: string) => records.find((p) => p.id.startsWith(`${id}-rev-`));
    expect(archiveOf('pln_r8_edit_cover')?.deliveryResults?.[0]).toMatchObject({ status: 'PUBLISHED' });
    expect(archiveOf('pln_r8_edit_cover')?.deliveryResults?.[0].contentRevision).toBeUndefined();
    expect(archiveOf('pln_r8_edit_plain')?.deliveryResults?.[0].contentRevision).toEqual(expect.any(String));
  });

  it('R8 [productionCore:4333]: a manual publish re-checks the legacy-cover hold after it owns the claim and releases the claim without dispatching', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-claim-recheck@voution.test');
    await connect(repo, owner, 'threads', 'th_1', 'th_tok_1');
    const at = new Date(Date.now() - 60_000).toISOString();
    const post: PlannerPost = { ...coverPost(owner.blogId, 'pln_r8_claim', at), status: 'DRAFT' };
    await addPosts(repo, owner, [post]);
    const revision: PlannerPost = {
      ...post, id: `${post.id}-rev-a`, status: 'PUBLISHED',
      deliveryResults: [{ network: 'threads', status: 'PUBLISHED', detail: 'Earlier delivery', attemptedAt: at }]
    };
    const claim = repo.claimManualPostPublish.bind(repo);
    let claimed = 0;
    vi.spyOn(repo, 'claimManualPostPublish').mockImplementation(async (params) => {
      const token = await claim(params);
      claimed += 1;
      // A matching unverified receipt is committed to Trash right after the claim is taken.
      const user = (await repo.getUserById(owner.userId))!;
      user.workspace.deletedPosts.push({ ...revision, deletedAt: new Date().toISOString() });
      await repo.saveUser(user);
      return token;
    });
    let threadsCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (urlOf(input).includes('graph.threads.net')) threadsCalls += 1;
      return new Response(JSON.stringify({ id: 'th_sent', status: 'FINISHED' }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
    });
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${post.id}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'PUBLISHED' }
    });
    vi.restoreAllMocks();
    expect(claimed).toBe(1);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'UNVERIFIED_LEGACY_COVER_RECEIPT', networks: ['threads'] });
    expect(threadsCalls).toBe(0);
    const stored = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === post.id)!;
    expect(stored.status).toBe('DRAFT');
    // The claim was released, not left to expire.
    expect(await repo.claimManualPostPublish({
      postId: post.id, userId: owner.userId, blogId: owner.blogId, scheduledAt: at, staleSeconds: 120
    })).toEqual(expect.any(String));
  });

  it('R8 [productionExtras:2289]: Trash restore does not mark a post published from a revision receipt recorded for another account', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-restore-account@voution.test');
    await connect(repo, owner, 'threads', 'th_B', null);
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const plain = (id: string): PlannerPost => ({ ...coverPost(owner.blogId, id, futureIso), media: [] });
    const digest = await computePlannerContentRevision(plain('x'));
    const onAccount = (accountId: string | undefined): PostDeliveryResult => ({
      network: 'threads', status: 'PUBLISHED', detail: 'Posted live', attemptedAt: futureIso,
      contentRevision: digest, providerPostId: 'th_post', ...(accountId ? { accountId } : {})
    });
    await addPosts(repo, owner, [], [
      plain('pln_r8_other_acct'),
      { ...plain('pln_r8_other_acct-rev-abcd1234'), status: 'PUBLISHED', deliveryResults: [onAccount('th_A')] },
      plain('pln_r8_same_acct'),
      { ...plain('pln_r8_same_acct-rev-abcd1234'), status: 'PUBLISHED', deliveryResults: [onAccount('th_B')] },
      plain('pln_r8_unknown_acct'),
      { ...plain('pln_r8_unknown_acct-rev-abcd1234'), status: 'PUBLISHED', deliveryResults: [onAccount(undefined)] }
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
    // Delivered to account A only; the brand now publishes to B, which has not received it.
    const other = await restore('pln_r8_other_acct');
    expect(other.status).toBe('SCHEDULED');
    expect(other.deliveryResults ?? []).toEqual([]);
    // Controls: same account, and a receipt with no recorded account, still count as delivered.
    expect((await restore('pln_r8_same_acct')).status).toBe('PUBLISHED');
    expect((await restore('pln_r8_unknown_acct')).status).toBe('PUBLISHED');
  });

  it('R8 [socialPublish:407]: an unverified legacy receipt kept as account history holds a retry to that account only', async () => {
    const post = coverPost(1, 'pln_r8_history', new Date().toISOString());
    const legacy = await computeLegacyPlannerContentRevision(post);
    const current = await computePlannerContentRevision(post);
    const legacyOnA: PostDeliveryResult = {
      network: 'threads', status: 'PUBLISHED', detail: 'Before upgrade, account A', attemptedAt: post.scheduledAt,
      accountId: 'account-a', contentRevision: legacy
    };
    const hold = (account: string | undefined) => resolveLegacyCoverPublishHold({
      post, plannerPosts: [], ...(account ? { expectedDestinationAccountIds: { threads: account } } : {})
    });
    // A failed attempt on account B carries A's legacy delivery as history.
    post.deliveryResults = [{
      network: 'threads', status: 'FAILED', detail: 'Failed on account B', attemptedAt: post.scheduledAt,
      accountId: 'account-b', contentRevision: current, supersededAccountReceipts: [legacyOnA]
    }];
    expect(await hold('account-a')).toMatchObject({ networks: ['threads'] });
    expect(await hold('account-b')).toBeNull();
    // B published: reconnecting A is still held, B is skipped by the publisher and not held.
    post.deliveryResults = [{
      network: 'threads', status: 'PUBLISHED', detail: 'Posted on account B', attemptedAt: post.scheduledAt,
      accountId: 'account-b', contentRevision: current, supersededAccountReceipts: [legacyOnA]
    }];
    expect(await hold('account-a')).toMatchObject({ networks: ['threads'] });
    expect(await hold('account-b')).toBeNull();
    // Verified evidence for the current cover on account A clears the hold for A.
    post.deliveryResults = [{
      network: 'threads', status: 'FAILED', detail: 'Failed on account B', attemptedAt: post.scheduledAt,
      accountId: 'account-b', contentRevision: current,
      supersededAccountReceipts: [legacyOnA, { ...legacyOnA, contentRevision: current }]
    }];
    expect(await hold('account-a')).toBeNull();
    // An unstamped history receipt for A (older still) is held the same way.
    post.deliveryResults = [{
      network: 'threads', status: 'FAILED', detail: 'Failed on account B', attemptedAt: post.scheduledAt,
      accountId: 'account-b', contentRevision: current,
      supersededAccountReceipts: [{ ...legacyOnA, contentRevision: undefined }]
    }];
    expect(await hold('account-a')).toMatchObject({ networks: ['threads'] });
    expect(await hold('account-b')).toBeNull();
  });

  it('R8 [PlannerView:1314]: the hold reason only gives steps a browser user can carry out', async () => {
    const post = coverPost(1, 'pln_r8_reason', new Date().toISOString());
    post.deliveryResults = [{
      network: 'threads', status: 'PUBLISHED', detail: 'Earlier delivery', attemptedAt: post.scheduledAt
    }];
    const hold = await resolveLegacyCoverPublishHold({ post, plannerPosts: [] });
    expect(hold?.reason).toContain('move this post to Trash');
    expect(hold?.reason).toContain('create a new post');
    expect(hold?.reason).not.toContain('remove that destination from the post;');
    // Live at the held destination with other destinations still to go: Trash plus a new post
    // for only the remaining destinations, after checking each one.
    expect(hold?.reason).toContain('Check each destination of this post first');
    expect(hold?.reason).toContain('if other destinations still need the post, create a new post for only those destinations');
    // Nothing in the text suggests an edit releases the hold; a cover-only change does not.
    expect(hold?.reason).toContain('Changing only the cover image of this post does not release the hold');
    expect(hold?.reason).not.toContain('is not held');
    const coverOnly: PlannerPost = {
      ...post,
      media: post.media.map((m) => ({ ...m, thumbnailUrl: 'https://cdn.example.com/r8-other-cover.jpg' }))
    };
    expect(await resolveLegacyCoverPublishHold({ post: coverOnly, plannerPosts: [] })).toMatchObject({
      networks: ['threads']
    });
  });

  it('R8 [socialPublish:790]: a Telegram post sent to an overridden chat is not sent again after the default chat changes', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-telegram-chat@voution.test');
    // The credential's default chat is now B; both posts were delivered while it was A.
    await connect(repo, owner, 'telegram', 'chat_B', 'tgbot:123456:r8token');
    const at = new Date(Date.now() - 60_000).toISOString();
    const base = (id: string): PlannerPost => ({
      ...coverPost(owner.blogId, id, at), networks: ['telegram'], media: [], status: 'FAILED'
    });
    const overridden: PlannerPost = { ...base('pln_r8_tg_override'), networkOverrides: { telegram: { chatId: '@r8channel' } } };
    overridden.deliveryResults = [{
      network: 'telegram', status: 'PUBLISHED', detail: 'Posted live (sendMessage)', attemptedAt: at,
      providerPostId: '77', accountId: 'chat_A', telegramChatId: '-100777',
      contentRevision: await computePlannerContentRevision(overridden)
    }];
    const defaultChat: PlannerPost = base('pln_r8_tg_default');
    defaultChat.deliveryResults = [{
      network: 'telegram', status: 'PUBLISHED', detail: 'Posted live (sendMessage)', attemptedAt: at,
      providerPostId: '78', accountId: 'chat_A', telegramChatId: 'chat_A',
      contentRevision: await computePlannerContentRevision(defaultChat)
    }];
    await addPosts(repo, owner, [overridden, defaultChat]);

    const sentTo: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (urlOf(input).includes('api.telegram.org')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { chat_id?: string };
        sentTo.push(String(body.chat_id));
        return Response.json({ ok: true, result: { message_id: 99, chat: { id: -100999 } } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const publish = (id: string) => app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${id}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'PUBLISHED' }
    });

    // Same content, same overridden chat: already delivered, nothing is sent.
    await publish(overridden.id);
    expect(sentTo).toEqual([]);
    const stored = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === overridden.id)!;
    expect(stored.status).toBe('PUBLISHED');
    expect(stored.deliveryResults?.[0]).toMatchObject({ providerPostId: '77', telegramChatId: '-100777' });

    // Control: without an override the post goes to the default chat, which changed from A to B.
    await publish(defaultChat.id);
    expect(sentTo).toEqual(['chat_B']);
  });

  it('R8 [remoteAdCampaigns:451]: a confirmed Meta update whose completion save fails once is completed on retry and leaves no marker', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-complete-retry@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'r8_retry');
    const taskId = await requestAndApproveAdUpdate(app, owner, adId, 1);
    let posts = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (urlOf(input).includes('r8_retry') && init?.method === 'POST') {
        posts += 1;
        return Response.json({ success: true });
      }
      return new Response('{}', { status: 500 });
    });
    const saveNormally = repo.saveUser.bind(repo);
    let failures = 0;
    vi.spyOn(repo, 'saveUser').mockImplementation(async (user, options) => {
      const campaign = user.workspace.adCampaigns.find((c) => c.id === adId);
      if (campaign?.status === 'PAUSED' && failures === 0) {
        failures += 1;
        throw new Error('Simulated storage failure on the completion save');
      }
      await saveNormally(user, options);
    });
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    vi.restoreAllMocks();
    expect(failures).toBe(1);
    expect(posts).toBe(1);
    expect(res.statusCode).toBe(200);
    const after = (await repo.getUserById(owner.userId))!;
    const campaign = after.workspace.adCampaigns.find((c) => c.id === adId)!;
    expect(campaign.status).toBe('PAUSED');
    expect(campaign.activeStatusOps ?? []).toEqual([]);
    const task = after.workspace.reviewTasks.find((t) => t.id === taskId)!;
    expect(task.consumedAt).toBeTruthy();
    expect(task.pendingOpToken).toBeUndefined();
  });

  it('R8 [remoteAdCampaigns:451]: a signed-in reconcile clears a stranded marker from live Meta state, keeps the approval consumed, and changes nothing when the read-back fails', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-reconcile@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'r8_stranded');
    const taskId = await requestAndApproveAdUpdate(app, owner, adId, 1);
    // Meta confirms the write, every completion save fails: the marker is stranded.
    let liveStatus: 'ACTIVE' | 'PAUSED' = 'ACTIVE';
    let readBackWorks = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (url.includes('r8_stranded') && init?.method === 'POST') {
        liveStatus = 'PAUSED';
        return Response.json({ success: true });
      }
      if (url.includes('r8_stranded') && readBackWorks) {
        return Response.json({ id: 'r8_stranded', status: liveStatus, effective_status: liveStatus, daily_budget: '5000000' });
      }
      return new Response('{}', { status: 500 });
    });
    const saveNormally = repo.saveUser.bind(repo);
    const saveSpy = vi.spyOn(repo, 'saveUser').mockImplementation(async (user, options) => {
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
    saveSpy.mockRestore();
    expect(stranded.statusCode).toBe(500);
    const load = async () => {
      const user = (await repo.getUserById(owner.userId))!;
      return {
        campaign: user.workspace.adCampaigns.find((c) => c.id === adId)!,
        task: user.workspace.reviewTasks.find((t) => t.id === taskId)!
      };
    };
    const before = await load();
    expect(before.campaign.status).toBe('ACTIVE');
    expect(before.campaign.activeStatusOps).toHaveLength(1);
    expect(before.task.pendingOpToken).toBe(before.campaign.activeStatusOps![0]);
    const consumedAt = before.task.consumedAt;
    expect(consumedAt).toBeTruthy();

    const reconcile = (headers: Record<string, string>) => app.inject({
      method: 'POST',
      url: `/api/v2/advertising/campaigns/${adId}/reconcile-operations`,
      headers
    });
    // An API token cannot clear markers.
    const viaToken = await reconcile(owner.bearer);
    expect(viaToken.statusCode).toBe(403);
    expect(viaToken.json().code).toBe('HUMAN_SESSION_REQUIRED');
    // A failed read-back changes nothing.
    const unread = await reconcile(browserHeaders(owner.cookie));
    expect(unread.statusCode).toBe(502);
    expect(unread.json().code).toBe('PROVIDER_RECONCILIATION_FAILED');
    expect((await load()).campaign.activeStatusOps).toEqual(before.campaign.activeStatusOps);

    readBackWorks = true;
    const done = await reconcile(browserHeaders(owner.cookie));
    expect(done.statusCode).toBe(200);
    expect(done.json().clearedMarkers).toBe(1);
    const after = await load();
    expect(after.campaign.status).toBe('PAUSED');
    expect(after.campaign.activeStatusOps).toEqual([]);
    expect(after.campaign.statusOverlapDetected).toBe(false);
    // Completion is recorded; the approval is not reopened.
    expect(after.task.consumedAt).toBe(consumedAt);
    expect(after.task.pendingOpToken).toBeUndefined();
    const replay = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    expect(replay.statusCode).toBe(403);
  });

  it('R8 [remoteAdCampaigns:451]: a request still in flight when its marker is reconciled away does not apply its own acknowledgement', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-reconcile-fence@voution.test');
    const adId = await seedImportedCampaign(repo, owner, 'r8_fence');
    await requestAndApproveAdUpdate(app, owner, adId, 1);
    let liveStatus: 'ACTIVE' | 'PAUSED' = 'ACTIVE';
    let reconcileStatus = 0;
    let storedAfterReconcile = '';
    const readStates: string[] = [];
    let readBacks = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (url.includes('r8_fence') && init?.method === 'POST') {
        // This request's write has landed in Meta: the first read-back (the operator's) sees PAUSED.
        liveStatus = 'PAUSED';
        // While the provider call is in flight, a signed-in person reconciles the campaign.
        const res = await app.inject({
          method: 'POST',
          url: `/api/v2/advertising/campaigns/${adId}/reconcile-operations`,
          headers: browserHeaders(owner.cookie)
        });
        reconcileStatus = res.statusCode;
        storedAfterReconcile = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find((c) => c.id === adId)!.status;
        // Someone else re-activates the campaign in Meta after this request's write landed.
        liveStatus = 'ACTIVE';
        return Response.json({ success: true });
      }
      if (url.includes('r8_fence')) {
        readBacks += 1;
        readStates.push(liveStatus);
        return Response.json({ id: 'r8_fence', status: liveStatus, effective_status: liveStatus, daily_budget: '5000000' });
      }
      return new Response('{}', { status: 500 });
    });
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    vi.restoreAllMocks();
    expect(reconcileStatus).toBe(200);
    expect(res.statusCode).toBe(200);
    // The in-flight request saw its marker gone, read Meta again and stored the live state
    // instead of its own PAUSED acknowledgement.
    expect(readBacks).toBeGreaterThanOrEqual(2);
    // The two reads returned different states: the operator's read stored PAUSED, and the final
    // ACTIVE below can therefore only come from the in-flight request's own later read.
    expect(readStates[0]).toBe('PAUSED');
    expect(readStates[readStates.length - 1]).toBe('ACTIVE');
    expect(storedAfterReconcile).toBe('PAUSED');
    expect(res.json().detail).toContain('Reconciled live Meta Ads state');
    const campaign = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find((c) => c.id === adId)!;
    expect(campaign.status).toBe('ACTIVE');
    expect(campaign.activeStatusOps).toEqual([]);
  });

  it('R8 [tagTrackers:112]: an inventory row from another account is not attached to a publication through the planner-ID fallback', async () => {
    const { repo, app } = await newApp();
    const owner = await registerVerifiedUser(app, 'r8-tags@voution.test');
    const workspace = (await repo.getUserById(owner.userId))!.workspace;
    const at = '2026-11-20T03:00:00.000Z';
    const onA: PostDeliveryResult = {
      network: 'twitter', status: 'PUBLISHED', detail: 'Posted on account A', attemptedAt: at,
      accountId: 'tw_A', providerPostId: 'tw_a_post'
    };
    const onB: PostDeliveryResult = {
      network: 'twitter', status: 'PUBLISHED', detail: 'Posted on account B', attemptedAt: '2026-11-21T03:00:00.000Z',
      accountId: 'tw_B', providerPostId: 'tw_b_post', supersededAccountReceipts: [onA]
    };
    const post: PlannerPost = {
      ...coverPost(owner.blogId, 'pln_r8_tag', at), text: 'Launch #r8launch', networks: ['twitter'], media: [],
      status: 'PUBLISHED', deliveryResults: [onB]
    };
    workspace.plannerPosts = [post];
    workspace.topPosts = [];
    // Only account A's delivery has been measured; its row is linked to the planner post.
    const rowA: EvolutionPostRow = {
      id: 'tp-pln_r8_tag-twitter', blogId: owner.blogId, network: 'twitter', title: 'Launch',
      publishedAt: '2026-11-20', format: 'TEXT', impressions: 120, reach: null, engagementRate: null, clicks: 7,
      plannerPostId: 'pln_r8_tag', providerPostId: 'tw_a_post', accountId: 'tw_A'
    };
    const entries = indexTaggedPublications(workspace, workspace.brands[0], [rowA]).get('r8launch') ?? [];
    // Two publications; A's metrics are counted once and B's are unmeasured.
    expect(entries).toHaveLength(2);
    // The deliveries are told apart by publication day (A the 20th, B the 21st, in UTC and in
    // every timezone alike since both are at 03:00Z a day apart): the figures belong to A.
    const [entryA, entryB] = [...entries].sort((x, y) => x.day.localeCompare(y.day));
    expect(entryA.day < entryB.day).toBe(true);
    expect({ impressions: entryA.impressions, clicks: entryA.clicks }).toEqual({ impressions: 120, clicks: 7 });
    expect({ impressions: entryB.impressions, clicks: entryB.clicks }).toEqual({ impressions: null, clicks: null });

    // Control: a receipt with no recorded account or provider post still uses the planner row.
    workspace.plannerPosts = [{
      ...post,
      deliveryResults: [{ network: 'twitter', status: 'PUBLISHED', detail: 'Posted', attemptedAt: at }]
    }];
    const legacy = indexTaggedPublications(workspace, workspace.brands[0], [rowA]).get('r8launch') ?? [];
    expect(legacy).toHaveLength(1);
    expect(legacy[0].impressions).toBe(120);
  });

  it('R8 [memoryRepository:1258]: a finalize whose flush fails does not overwrite a claim taken while that flush was pending', async () => {
    let parkNextFlush = false;
    let rejectParked: ((err: Error) => void) | null = null;
    const repo = new MemoryPlatformRepository(undefined, () => {
      if (parkNextFlush) {
        parkNextFlush = false;
        return new Promise<void>((_resolve, reject) => {
          rejectParked = reject;
        });
      }
      return Promise.resolve();
    });
    const claimParams = { postId: 'pln_r8_mem', userId: 1, blogId: 1, scheduledAt: new Date().toISOString(), staleSeconds: 120 };
    const first = (await repo.claimManualPostPublish(claimParams))!;
    expect(first).toEqual(expect.any(String));

    // The finalize has changed the row in memory and is waiting on a flush that will fail.
    parkNextFlush = true;
    const finalize = repo.finalizeScheduledPost('pln_r8_mem', first, 'FAILED').then(() => 'saved', () => 'failed');
    await vi.waitFor(() => expect(rejectParked).not.toBeNull());
    // A second publisher asks for the claim while that flush is pending.
    const secondClaim = repo.claimManualPostPublish(claimParams);
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    rejectParked!(new Error('ENOSPC: disk full'));
    expect(await finalize).toBe('failed');
    const second = await secondClaim;

    // The finalize did not commit, so the first claim is still the owner and no second claim may
    // be handed out (on f30861e a token is returned and then silently overwritten by the rollback).
    expect(second).toBeNull();
    expect(await repo.renewPublishClaim('pln_r8_mem', first)).toBe(true);
  });

  it('R8 [memoryRepository:1258]: a claim whose own flush fails is rolled back', async () => {
    let failNext = false;
    const repo = new MemoryPlatformRepository(undefined, () => {
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error('ENOSPC: disk full'));
      }
      return Promise.resolve();
    });
    const claimParams = { postId: 'pln_r8_mem2', userId: 1, blogId: 1, scheduledAt: new Date().toISOString(), staleSeconds: 120 };
    failNext = true;
    await expect(repo.claimManualPostPublish(claimParams)).rejects.toThrow('ENOSPC');
    // Nothing was left claimed in memory by the failed attempt.
    expect(await repo.claimManualPostPublish(claimParams)).toEqual(expect.any(String));
  });
});
