import { afterEach, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { handleEdgeApiRequest } from '../cloudflare/edgeRouter.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { computeNextAutoListRunIso } from '../services/autolistSchedule.js';
import { buildPostRow } from '../services/postMetrics.js';
import { publishPostToConnectedNetworks } from '../services/socialPublish.js';
import { resolveZonedLocalDateTime } from '../services/timezone.js';
import { planCheckoutAction } from '../../src/utils/planCheckout.js';
import type { NetworkKey, PaymentOrderRow, PlannerPost, PlatformRepository } from '../types.js';
import { createBrandHarness, REPOS } from './audit7Batch7Harness.js';

const appClosers: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const close of appClosers.splice(0)) await close();
});

async function workspace(repo: PlatformRepository, network: NetworkKey, tag: string) {
  const h = await createBrandHarness(`${tag}@example.test`, repo);
  appClosers.push(() => h.app.close());
  await repo.saveOAuthCredential({
    userId: h.userId, blogId: h.blogId, network, accessToken: 'mock', refreshToken: null,
    expiresAt: null, accountId: 'mock', accountName: 'Mock', updatedAt: new Date().toISOString()
  });
  return h;
}

function scheduledPost(blogId: number, network: NetworkKey, id: string): PlannerPost {
  return {
    id, blogId, networks: [network], text: 'Scheduled news', media: [],
    firstComment: '', notes: '', status: 'SCHEDULED',
    scheduledAt: new Date(Date.now() - 60_000).toISOString()
  };
}

for (const [label, makeRepo] of REPOS) {
  it(`renews a publishing claim throughout a slow provider request (${label})`, async () => {
    const repo = makeRepo();
    const h = await workspace(repo, 'twitter', 'slow-publish');
    await h.mutate((state) => { state.plannerPosts.push(scheduledPost(h.blogId, 'twitter', 'slow')); });
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const accept = () => Response.json({ data: { id: 'provider-id' } }, { status: 201 });
    const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => accept());
    send.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return accept();
    });
    const first = runScheduledJobs(repo, undefined, { onlyUserId: h.userId });
    await started.promise;
    try {
      await vi.advanceTimersByTimeAsync(130_000);
      await runScheduledJobs(repo, undefined, { onlyUserId: h.userId });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
      await first;
    }
    expect((await h.workspace()).plannerPosts[0].status).toBe('PUBLISHED');
  });

  it(`preserves a settled order and its coupon after a stale failure (${label})`, async () => {
    const repo = makeRepo();
    const makeOrder = (orderId: string): PaymentOrderRow => ({
      orderId, userId: 1, plan: 'STARTER', provider: 'stripe', providerRef: 'mock',
      amountIdr: 49000, amountUsd: 5, status: 'PENDING', couponCode: 'SAVE',
      checkoutUrl: null, createdAt: new Date().toISOString(), paidAt: null
    });
    const reserve = async (order: PaymentOrderRow) => {
      await repo.savePaymentOrder(order);
      await repo.reserveCouponRedemption({ orderId: order.orderId, userId: 1, code: 'SAVE', maxRedemptions: 3 });
    };
    const settled = makeOrder('settled-first');
    const earlyFailure = makeOrder('failed-first');
    await reserve(settled);
    expect(await repo.claimPaymentOrderFulfillment(settled.orderId)).toBe('claimed');
    expect(await repo.failPendingPaymentOrder(settled.orderId, 'EXPIRED')).toBeNull();
    await repo.completePaymentOrderFulfillment(settled.orderId, settled.createdAt);
    expect(await repo.failPendingPaymentOrder(settled.orderId, 'EXPIRED')).toBeNull();
    expect(await repo.getPaymentOrder(settled.orderId)).toMatchObject({ status: 'PAID' });
    expect(await repo.countCouponRedemptions('SAVE')).toBe(1);
    await reserve(earlyFailure);
    expect(await repo.failPendingPaymentOrder(earlyFailure.orderId, 'FAILED')).toBe('SAVE');
    expect(await repo.getPaymentOrder(earlyFailure.orderId)).toMatchObject({ status: 'FAILED' });
    expect(await repo.countCouponRedemptions('SAVE')).toBe(1);
    expect(await repo.claimPaymentOrderFulfillment(earlyFailure.orderId)).toBe('claimed');
    await repo.completePaymentOrderFulfillment(earlyFailure.orderId, earlyFailure.createdAt);
    expect(await repo.getPaymentOrder(earlyFailure.orderId)).toMatchObject({ status: 'PAID' });
    expect(await repo.countCouponRedemptions('SAVE')).toBe(2);
  });

  it(`keeps the newest measurement across overlapping inventory writes (${label})`, async () => {
    const repo = makeRepo();
    const post = {
      id: 'local-123', blogId: 1, network: 'instagram' as const, title: 'Update',
      publishedAt: '2026-11-30', providerPostId: 'mock-123', format: 'IMAGE'
    };
    const observe = (reach: number, hour: string) => buildPostRow(post, {
      reach, impressions: reach, interactions: 2, source: 'mock-insights',
      observedAt: `2026-12-01T${hour}:00:00.000Z`
    });
    await Promise.all([
      repo.upsertPostInventory(1, [observe(120, '12')]),
      repo.upsertPostInventory(1, [observe(80, '11')])
    ]);
    expect(await repo.listPostInventory(1)).toMatchObject([{ reach: 120 }]);
    await repo.upsertPostInventory(1, [observe(100, '13')]);
    expect(await repo.listPostInventory(1)).toMatchObject([{ reach: 100 }]);
  });
}

it('resumes a Threads chain at the first unsent reply', async () => {
  const repo = REPOS[0][1]();
  const h = await workspace(repo, 'threads', 'threads-retry');
  const state = await h.workspace();
  const post = {
    ...scheduledPost(h.blogId, 'threads', 'thread'),
    networkOverrides: { threads: { threadParts: ['Opening', 'Reply'] } }
  };
  const attempted: Array<[string | null, string | null]> = [];
  let replyAttempts = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/threads_publish')) {
      return Response.json({ id: `accepted-${url.searchParams.get('creation_id')}` });
    }
    const text = url.searchParams.get('text');
    attempted.push([text, url.searchParams.get('reply_to_id')]);
    if (text === 'Reply' && ++replyAttempts === 1) return Response.json({}, { status: 503 });
    return Response.json({ id: text === 'Opening' ? 'root' : 'reply' });
  });
  const first = await publishPostToConnectedNetworks({ repo, workspace: state, post });
  expect(first.deliveryResults).toMatchObject([{ status: 'FAILED', threadPartIds: ['accepted-root'] }]);
  const second = await publishPostToConnectedNetworks({ repo, workspace: state, post });
  expect(second.deliveryResults).toMatchObject([{ status: 'PUBLISHED', providerPostId: 'accepted-root' }]);
  expect(attempted).toEqual([['Opening', null], ['Reply', 'accepted-root'], ['Reply', 'accepted-root']]);
});

it('drains ten due publications in one VPS scheduler tick', async () => {
  const repo = REPOS[1][1]();
  const h = await workspace(repo, 'twitter', 'vps-burst');
  await h.mutate((state) => {
    for (let i = 0; i < 10; i += 1) {
      state.plannerPosts.push(scheduledPost(h.blogId, 'twitter', `batch-${i}`));
    }
  });
  let nextId = 0;
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ data: { id: `provider-${++nextId}` } }, { status: 201 })
  );
  const summary = await runScheduledJobs(repo, undefined, { runtime: 'vps', pruneExpired: true });
  expect(summary.publishedCount).toBe(10);
  expect(summary.hasDuePostBacklog).toBe(false);
  expect(send).toHaveBeenCalledTimes(10);
});

it('requires a video ID for the direct YouTube upload path', async () => {
  const repo = REPOS[0][1]();
  const h = await workspace(repo, 'youtube', 'direct-youtube-receipt');
  const post: PlannerPost = {
    ...scheduledPost(h.blogId, 'youtube', 'direct-upload'),
    media: [{ type: 'VIDEO', url: 'https://example.test/sample.mp4' }]
  };
  vi.spyOn(globalThis, 'fetch')
    .mockImplementationOnce(async () => new Response(new Uint8Array(16), { headers: { 'Content-Type': 'video/mp4' } }))
    .mockImplementationOnce(async () => new Response(null, { headers: { Location: 'https://www.googleapis.com/mock-session' } }))
    .mockImplementationOnce(async () => Response.json({}));
  const result = await publishPostToConnectedNetworks({ repo, workspace: await h.workspace(), post });
  expect(result.allSucceeded).toBe(false);
  expect(result.deliveryResults).toMatchObject([{ status: 'FAILED', detail: expect.stringContaining('video ID') }]);
});

it('offers renewals for finite paid terms and keeps permanent and trial actions distinct', () => {
  const paid = { plan: 'STARTER' as const, brandLimit: 2, validUntil: '2026-12-31T00:00:00Z' };
  expect(planCheckoutAction('STARTER', paid)).toBe('renew');
  expect(planCheckoutAction('STARTER', { ...paid, trialActive: true })).toBe('subscribe');
  expect(planCheckoutAction('STARTER', { ...paid, role: 'ADMIN' })).toBe('current');
  expect(planCheckoutAction('FREE', { ...paid, plan: 'FREE' })).toBe('current');
});

it.each([
  ['2026-03-08T04:30:00Z', '2026-03-08T14:00:00.000Z'],
  ['2026-11-01T03:30:00Z', '2026-11-01T15:00:00.000Z']
])('finds the next local occurrence around the clock change at %s', (start, next) => {
  expect(computeNextAutoListRunIso('Daily at 10:00', 'America/New_York', Date.parse(start))).toBe(next);
});

it.each(['2026-02-30T10:00', '2026-02-30T10:00Z', '2026-02-30T10:00+07:00'])(
  'rejects the impossible calendar date %s', (input) => {
    expect(resolveZonedLocalDateTime(input, 'Asia/Jakarta')).toMatchObject({ ok: false });
    expect(resolveZonedLocalDateTime('2028-02-29T10:00+07:00', 'Asia/Jakarta')).toMatchObject({ ok: true });
  }
);

it('rejects partial Turnstile settings during VPS startup and on the Worker auth config route', async () => {
  const env = { TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: 'server-only' };
  await expect(buildApp(REPOS[0][1](), env)).rejects.toThrow('Configure TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY together');
  const result = await handleEdgeApiRequest(new Request('https://example.test/api/v2/auth/config'), {
    ...env, ALLOW_EPHEMERAL_MEMORY_FALLBACK: 'true'
  });
  expect(result.status).toBe(503);
  expect(await result.text()).not.toContain(env.TURNSTILE_SECRET_KEY);
});

it('exposes the configured commit revision for release verification', async () => {
  const revision = 'abcdef0123456789abcdef0123456789abcdef01';
  const app = await buildApp(REPOS[0][1](), { APP_REVISION: revision });
  appClosers.push(() => app.close());
  const result = await app.inject('/api/v2/system/readiness');
  expect(result.json()).toMatchObject({ ok: true, revision });
});
