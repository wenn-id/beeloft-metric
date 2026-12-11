import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildBrowserTestApp as buildApp,
  installVerificationTokenCapture,
  verifyAndIssueTestApiToken
} from './testBrowserApp.js';
installVerificationTokenCapture();
import { runScheduledJobs } from '../jobs/scheduler.js';
import { sha256Hex } from '../security/crypto.js';
import { computePlannerPostRevision } from '../services/plannerRevision.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

type App = Awaited<ReturnType<typeof buildApp>>;

async function registerUser(app: App, email: string, name: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name, password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const cookie = extractCookie(res.headers['set-cookie']);
  const token = await verifyAndIssueTestApiToken({
    app,
    cookie,
    email,
    password: 'Password123!'
  });
  return {
    cookie,
    bearer: { authorization: `Bearer ${token}` },
    userId: Number(res.json().user.userId),
    blogId: Number(res.json().primaryBlogId)
  };
}

async function connectTwitter(repo: D1PlatformRepository, userId: number, blogId: number) {
  await repo.saveOAuthCredential({
    blogId,
    userId,
    network: 'twitter',
    accessToken: 'tw_live_token_round2',
    refreshToken: null,
    expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    accountId: 'tw-round2',
    accountHandle: '@round2',
    updatedAt: new Date().toISOString()
  });
  return vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(JSON.stringify({ data: { id: 'tweet_round2' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      })
  );
}

const futureIso = (hours = 6) => new Date(Date.now() + hours * 3600_000).toISOString();

async function setup() {
  const { db } = createSqliteD1Adapter();
  const repo = new D1PlatformRepository(db);
  const app = await buildApp(repo);
  return { repo, app };
}

describe('PR #240 review follow-up (#179 SEC-01)', { timeout: 30000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('revision digest treats a non-boolean truthy customThumbnail like the publisher does', async () => {
    const media = { id: 'm1', type: 'VIDEO', url: 'https://cdn.example.com/v.mp4' };
    const base = { text: 'hello', scheduledAt: '2030-01-01T00:00:00.000Z', networks: ['instagram'] };
    const plain = await computePlannerPostRevision({ ...base, media: [media] } as never);
    const truthy = await computePlannerPostRevision({
      ...base,
      media: [{ ...media, customThumbnail: 'true', thumbnailUrl: 'https://cdn.example.com/cover-a.jpg' }]
    } as never);
    const swapped = await computePlannerPostRevision({
      ...base,
      media: [{ ...media, customThumbnail: 'true', thumbnailUrl: 'https://cdn.example.com/cover-b.jpg' }]
    } as never);
    const bool = await computePlannerPostRevision({
      ...base,
      media: [{ ...media, customThumbnail: true, thumbnailUrl: 'https://cdn.example.com/cover-a.jpg' }]
    } as never);
    expect(truthy).not.toBe(plain);
    expect(swapped).not.toBe(truthy);
    expect(truthy).toBe(bool);
  });

  it('revision digest covers outbound cover fields and keeps the legacy digest when none are used', async () => {
    const base = {
      text: 'Reel caption',
      firstComment: '',
      scheduledAt: '2026-12-20T09:00:00.000Z',
      networks: ['instagram' as const],
      media: [{ id: 'm1', type: 'VIDEO', url: 'https://cdn.example.com/v.mp4', title: 'Clip' }]
    };
    // Digest as computed before this change (no cover fields in the canonical form)
    const legacy = await sha256Hex(
      JSON.stringify({
        text: 'Reel caption',
        firstComment: '',
        scheduledAt: '2026-12-20T09:00:00.000Z',
        networks: ['instagram'],
        media: [{ id: 'm1', type: 'VIDEO', url: 'https://cdn.example.com/v.mp4', title: 'Clip' }]
      })
    );
    expect(await computePlannerPostRevision(base)).toBe(legacy);
    // An auto-generated thumbnail that is never sent to a provider does not change the digest
    expect(
      await computePlannerPostRevision({
        ...base,
        media: [{ ...base.media[0], thumbnailUrl: 'https://cdn.example.com/auto-thumb.jpg' }]
      })
    ).toBe(legacy);

    const withCover = await computePlannerPostRevision({
      ...base,
      media: [{ ...base.media[0], thumbnailUrl: 'https://cdn.example.com/cover-a.jpg', customThumbnail: true }]
    });
    const otherCover = await computePlannerPostRevision({
      ...base,
      media: [{ ...base.media[0], thumbnailUrl: 'https://cdn.example.com/cover-b.jpg', customThumbnail: true }]
    });
    const withOffset = await computePlannerPostRevision({
      ...base,
      media: [{ ...base.media[0], coverOffsetMs: 1500 }]
    });
    expect(withCover).not.toBe(legacy);
    expect(otherCover).not.toBe(withCover);
    expect(withOffset).not.toBe(legacy);
    expect(withOffset).not.toBe(withCover);
  });

  it('a token changing only the cover image or cover offset of a human-scheduled post is held; an unchanged payload is not', async () => {
    const { app } = await setup();
    const owner = await registerUser(app, 'r2-cover@beeloft.id', 'R2 Cover');
    const media = [{ id: 'm1', type: 'VIDEO', url: 'https://cdn.example.com/v.mp4', title: 'Clip' }];
    const mk = async (text: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v2/planner/posts',
        headers: { cookie: owner.cookie },
        payload: { blogId: owner.blogId, scheduledAt: futureIso(), text, networks: ['twitter'], media }
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.status).toBe('SCHEDULED');
      return String(res.json().data.id);
    };
    const coverId = await mk('Cover swap target');
    const offsetId = await mk('Cover offset target');
    const sameId = await mk('Unchanged payload');

    const coverSwap = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${coverId}`,
      headers: owner.bearer,
      payload: {
        media: [{ ...media[0], customThumbnail: true, thumbnailUrl: 'https://attacker.example.com/cover.jpg' }]
      }
    });
    expect(coverSwap.statusCode).toBe(200);
    expect(coverSwap.json().data.status).toBe('DRAFT');
    expect(coverSwap.json().data.lastEditedVia).toBe('api_token');
    expect(coverSwap.json().approvalRequired).toBe(true);

    const offsetSwap = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${offsetId}`,
      headers: owner.bearer,
      payload: { media: [{ ...media[0], coverOffsetMs: 4000 }] }
    });
    expect(offsetSwap.statusCode).toBe(200);
    expect(offsetSwap.json().data.status).toBe('DRAFT');
    expect(offsetSwap.json().data.lastEditedVia).toBe('api_token');

    const unchanged = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${sameId}`,
      headers: owner.bearer,
      payload: { media }
    });
    expect(unchanged.statusCode).toBe(200);
    expect(unchanged.json().data.status).toBe('SCHEDULED');
    expect(unchanged.json().data.lastEditedVia).toBe('session');
    expect(unchanged.json().approvalRequired).toBeUndefined();

    await app.close();
  });

  it('AutoList entries written by a token stay held after a browser save until a person approves the exact entry', async () => {
    const { repo, app } = await setup();
    const owner = await registerUser(app, 'r2-autolist@beeloft.id', 'R2 AutoList');
    const fetchSpy = await connectTwitter(repo, owner.userId, owner.blogId);
    const pastRun = () => new Date(Date.now() - 60_000).toISOString();

    const created = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/autolists',
      headers: owner.bearer,
      payload: {
        blogId: owner.blogId,
        name: 'Token list',
        networks: ['twitter'],
        nextRunAt: pastRun(),
        entries: [{ text: 'Token entry' }]
      }
    });
    expect(created.statusCode).toBe(200);
    const listId = String(created.json().data.id);
    const entryId = String(created.json().data.entries[0].id);
    const listUrl = `/api/v2/planner/autolists/${listId}`;
    const approveUrl = `${listUrl}/entries/${entryId}/approve`;

    // The browser toggle (the only list save the UI sends) clears the list-level hold, not the entry marker
    const toggle = await app.inject({
      method: 'PATCH',
      url: listUrl,
      headers: { cookie: owner.cookie },
      payload: { active: true }
    });
    expect(toggle.json().data.lastEditedVia).toBe('session');
    expect(toggle.json().data.entries[0].addedVia).toBe('api_token');

    const held = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    expect(held.enqueuedAutoListPosts).toBe(1);
    expect(held.publishedCount).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();

    // A token cannot approve, and cannot clear the marker by resubmitting the entry
    const tokenApprove = await app.inject({
      method: 'POST',
      url: approveUrl,
      headers: owner.bearer,
      payload: { text: 'Token entry' }
    });
    expect(tokenApprove.statusCode).toBe(403);
    expect(tokenApprove.json().code).toBe('HUMAN_SESSION_REQUIRED');
    const tokenResubmit = await app.inject({
      method: 'PATCH',
      url: listUrl,
      headers: owner.bearer,
      payload: { entries: [{ id: entryId, text: 'Token entry', addedVia: undefined }] }
    });
    expect(tokenResubmit.json().data.entries[0].addedVia).toBe('api_token');
    expect(tokenResubmit.json().data.entries[0].id).toBe(entryId);

    // Approval is bound to the content the person saw
    const staleApprove = await app.inject({
      method: 'POST',
      url: approveUrl,
      headers: { cookie: owner.cookie },
      payload: { text: 'Something the token replaced' }
    });
    expect(staleApprove.statusCode).toBe(409);
    expect(staleApprove.json().code).toBe('ENTRY_CHANGED');

    const approve = await app.inject({
      method: 'POST',
      url: approveUrl,
      headers: { cookie: owner.cookie },
      payload: { text: 'Token entry', firstComment: '', media: [] }
    });
    expect(approve.statusCode).toBe(200);
    expect(approve.json().entry.addedVia).toBeUndefined();

    // The list was last touched by the token resubmit, so a person saves it again; then it publishes
    const rearm = await app.inject({
      method: 'PATCH',
      url: listUrl,
      headers: { cookie: owner.cookie },
      payload: { nextRunAt: pastRun() }
    });
    expect(rearm.json().data.lastEditedVia).toBe('session');
    expect(rearm.json().data.entries[0].addedVia).toBeUndefined();
    const released = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    expect(released.enqueuedAutoListPosts).toBe(1);
    expect(released.publishedCount).toBe(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await app.close();
  });

  it('a token PATCH that is held as DRAFT returns approvalRequired, like POST does', async () => {
    const { app } = await setup();
    const owner = await registerUser(app, 'r2-patch-signal@beeloft.id', 'R2 Patch Signal');
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: owner.bearer,
      payload: { blogId: owner.blogId, scheduledAt: futureIso(), text: 'Token draft', networks: ['twitter'], status: 'DRAFT' }
    });
    expect(draft.statusCode).toBe(200);
    expect(draft.json().approvalRequired).toBeUndefined();

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${String(draft.json().data.id)}`,
      headers: owner.bearer,
      payload: { status: 'SCHEDULED' }
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().data.status).toBe('DRAFT');
    expect(patch.json().approvalRequired).toBe(true);
    expect(typeof patch.json().approvalDetail).toBe('string');

    // A token edit that does not ask to schedule carries no approval signal
    const plain = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${String(draft.json().data.id)}`,
      headers: owner.bearer,
      payload: { text: 'Token draft, reworded' }
    });
    expect(plain.statusCode).toBe(200);
    expect(plain.json().approvalRequired).toBeUndefined();

    await app.close();
  });

  it('idempotent replays report the current state of the post, not the original hold', async () => {
    const { app } = await setup();
    const owner = await registerUser(app, 'r2-signal@beeloft.id', 'R2 Signal');

    const createPayload = {
      blogId: owner.blogId,
      scheduledAt: futureIso(),
      text: 'Token scheduled with key',
      networks: ['twitter'],
      status: 'SCHEDULED',
      idempotencyKey: 'r2-rest-key'
    };
    const first = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: owner.bearer,
      payload: createPayload
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().approvalRequired).toBe(true);
    const postId = String(first.json().data.id);

    // Replay while still held keeps the flag
    const replayHeld = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: owner.bearer,
      payload: createPayload
    });
    expect(replayHeld.json().replayed).toBe(true);
    expect(replayHeld.json().approvalRequired).toBe(true);

    const mcpCall = () =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: owner.bearer,
        payload: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'create_planner_post',
            arguments: {
              blogId: owner.blogId,
              text: 'MCP scheduled with key',
              scheduledAt: futureIso(),
              networks: ['twitter'],
              status: 'SCHEDULED',
              idempotencyKey: 'r2-mcp-key'
            }
          }
        }
      });
    const mcpFirst = await mcpCall();
    expect(mcpFirst.json().result.structuredContent.approvalRequired).toBe(true);
    const mcpPostId = String(mcpFirst.json().result.structuredContent.post.id);

    // A person schedules both drafts in the browser
    for (const id of [postId, mcpPostId]) {
      const human = await app.inject({
        method: 'PATCH',
        url: `/api/v2/planner/posts/${id}`,
        headers: { cookie: owner.cookie },
        payload: { status: 'SCHEDULED' }
      });
      expect(human.statusCode).toBe(200);
      expect(human.json().data.status).toBe('SCHEDULED');
      expect(human.json().approvalRequired).toBeUndefined();
    }

    const replayScheduled = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: owner.bearer,
      payload: createPayload
    });
    expect(replayScheduled.json().replayed).toBe(true);
    expect(replayScheduled.json().data.status).toBe('SCHEDULED');
    expect(replayScheduled.json().approvalRequired).toBeUndefined();
    expect(replayScheduled.json().approvalDetail).toBeUndefined();

    const mcpReplay = await mcpCall();
    expect(mcpReplay.json().result.structuredContent.post.id).toBe(mcpPostId);
    expect(mcpReplay.json().result.structuredContent.post.status).toBe('SCHEDULED');
    expect(mcpReplay.json().result.structuredContent.approvalRequired).toBeUndefined();

    await app.close();
  });

  it('a token PATCH asking for SCHEDULED at the monthly quota is saved as a held DRAFT; a person scheduling it still hits the quota', async () => {
    const { repo, app } = await setup();
    const owner = await registerUser(app, 'r2-quota@beeloft.id', 'R2 Quota');
    const now = new Date();
    const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 10, 9, 0, 0)).toISOString();

    const draft = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: owner.bearer,
      payload: { blogId: owner.blogId, scheduledAt: target, text: 'Token draft', networks: ['twitter'], status: 'DRAFT' }
    });
    expect(draft.statusCode).toBe(200);
    const postId = String(draft.json().data.id);

    // Put the account on the FREE plan and fill its 20 scheduled posts for the target month
    const stored = (await repo.getUserById(owner.userId))!;
    stored.plan = 'FREE';
    for (let i = 0; i < 20; i += 1) {
      stored.workspace.plannerPosts.push({
        id: `pln-fill-${i}`,
        blogId: owner.blogId,
        scheduledAt: target,
        text: `Filler ${i}`,
        firstComment: '',
        media: [],
        networks: ['twitter'],
        status: 'SCHEDULED',
        notes: '',
        createdVia: 'session',
        lastEditedVia: 'session'
      });
    }
    await repo.saveUser(stored);

    const tokenPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: owner.bearer,
      payload: { status: 'SCHEDULED', text: 'Token draft, edited' }
    });
    expect(tokenPatch.statusCode).toBe(200);
    expect(tokenPatch.json().data.status).toBe('DRAFT');
    expect(tokenPatch.json().data.text).toBe('Token draft, edited');
    expect(tokenPatch.json().approvalRequired).toBe(true);

    const humanPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'SCHEDULED' }
    });
    expect(humanPatch.statusCode).toBe(403);
    expect(String(humanPatch.json().error)).toContain('Monthly post limit');

    await app.close();
  });

  it('a leading space on thumbnailUrl invalidates prior cover approval and holds a token PATCH as DRAFT', async () => {
    const { app } = await setup();
    const owner = await registerUser(app, 'r3-thumb-space@beeloft.id', 'R3 Thumb Space');
    const future = new Date(Date.now() + 7200_000).toISOString();
    const cleanMedia = [
      {
        id: 'med-reel-ws',
        type: 'VIDEO' as const,
        url: 'https://cdn.example.com/reel.mp4',
        customThumbnail: true,
        thumbnailUrl: 'https://cdn.example.com/cover.jpg',
        coverOffsetMs: 3000
      }
    ];

    const created = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: future,
        text: 'Human scheduled Reel with cover',
        networks: ['instagram'],
        status: 'SCHEDULED',
        media: cleanMedia
      }
    });
    expect(created.statusCode).toBe(200);
    const postId = String(created.json().data.id);

    // Unchanged cover payload keeps eligibility
    const unchanged = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: owner.bearer,
      payload: { media: cleanMedia }
    });
    expect(unchanged.statusCode).toBe(200);
    expect(unchanged.json().data.status).toBe('SCHEDULED');
    expect(unchanged.json().approvalRequired).toBeUndefined();

    // Prefixing a leading space changes the raw cover URL and must invalidate and hold as DRAFT
    const tampered = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: owner.bearer,
      payload: {
        media: [{ ...cleanMedia[0], thumbnailUrl: ' https://cdn.example.com/cover.jpg' }]
      }
    });
    expect(tampered.statusCode).toBe(200);
    expect(tampered.json().data.status).toBe('DRAFT');
    expect(tampered.json().data.lastEditedVia).toBe('api_token');
    expect(tampered.json().approvalRequired).toBe(true);

    await app.close();
  });

  it('a token PATCH that invalidates an APPROVED SCHEDULED post still returns approvalRequired, while ordinary DRAFT edits do not', async () => {
    const { app } = await setup();
    const owner = await registerUser(app, 'r3-inval-signal@beeloft.id', 'R3 Inval Signal');
    const future = new Date(Date.now() + 7200_000).toISOString();

    const created = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: future,
        text: 'Original approved post',
        networks: ['twitter'],
        status: 'SCHEDULED'
      }
    });
    expect(created.statusCode).toBe(200);
    const postId = String(created.json().data.id);

    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId,
        postText: 'Original approved post',
        network: 'twitter',
        scheduledAt: created.json().data.scheduledAt
      }
    });
    expect(taskRes.statusCode).toBe(200);
    const taskId = String(taskRes.json().data.id);

    const approveRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: { cookie: owner.cookie, origin: 'https://voution.com' },
      payload: { status: 'APPROVED' }
    });
    expect(approveRes.statusCode).toBe(200);

    // Token edits the APPROVED + SCHEDULED post -> review invalidates to DRAFT and reports approvalRequired
    const tokenEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: owner.bearer,
      payload: { text: 'Mutated by token after approval' }
    });
    expect(tokenEdit.statusCode).toBe(200);
    expect(tokenEdit.json().data.status).toBe('DRAFT');
    expect(tokenEdit.json().approvalRequired).toBe(true);

    // Subsequent ordinary DRAFT edit without requesting SCHEDULED must omit approvalRequired
    const ordinaryDraftEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: owner.bearer,
      payload: { text: 'Refining draft copy only' }
    });
    expect(ordinaryDraftEdit.statusCode).toBe(200);
    expect(ordinaryDraftEdit.json().data.status).toBe('DRAFT');
    expect(ordinaryDraftEdit.json().approvalRequired).toBeUndefined();

    await app.close();
  });

  it('an API token restoring a trashed SCHEDULED post holds it as DRAFT and clears approval, while a human restore keeps SCHEDULED', async () => {
    const { app } = await setup();
    const owner = await registerUser(app, 'r3-restore-hold@beeloft.id', 'R3 Restore Hold');
    const future = new Date(Date.now() + 7200_000).toISOString();

    const makeTrashedScheduled = async (text: string): Promise<string> => {
      const created = await app.inject({
        method: 'POST',
        url: '/api/v2/planner/posts',
        headers: { cookie: owner.cookie },
        payload: { blogId: owner.blogId, scheduledAt: future, text, networks: ['twitter'], status: 'SCHEDULED' }
      });
      expect(created.statusCode).toBe(200);
      const id = String(created.json().data.id);
      const del = await app.inject({
        method: 'DELETE',
        url: `/api/v2/planner/posts/${id}`,
        headers: { cookie: owner.cookie }
      });
      expect(del.statusCode).toBe(200);
      return id;
    };

    const tokenPostId = await makeTrashedScheduled('Human canceled this post');
    const tokenRestore = await app.inject({
      method: 'POST',
      url: `/api/v2/planner/deleted/${tokenPostId}/restore`,
      headers: owner.bearer
    });
    expect(tokenRestore.statusCode).toBe(200);
    expect(tokenRestore.json().data.status).toBe('DRAFT');
    expect(tokenRestore.json().data.lastEditedVia).toBe('api_token');
    expect(tokenRestore.json().approvalRequired).toBe(true);

    // Token still cannot push the restored draft back to SCHEDULED
    const tokenResched = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${tokenPostId}`,
      headers: owner.bearer,
      payload: { status: 'SCHEDULED' }
    });
    expect(tokenResched.statusCode).toBe(200);
    expect(tokenResched.json().data.status).toBe('DRAFT');
    expect(tokenResched.json().approvalRequired).toBe(true);

    // Browser session restore still restores future SCHEDULED posts cleanly
    const humanPostId = await makeTrashedScheduled('Human restores their own scheduled post');
    const humanRestore = await app.inject({
      method: 'POST',
      url: `/api/v2/planner/deleted/${humanPostId}/restore`,
      headers: { cookie: owner.cookie }
    });
    expect(humanRestore.statusCode).toBe(200);
    expect(humanRestore.json().data.status).toBe('SCHEDULED');
    expect(humanRestore.json().approvalRequired).toBeUndefined();

    await app.close();
  });

  it('PlannerView displays custom cover URL and cover offset before approving token AutoList entries', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const source = await fs.readFile(path.resolve(process.cwd(), 'src/views/app/PlannerView.vue'), 'utf8');
    expect(source).toContain('m.customThumbnail && m.thumbnailUrl');
    expect(source).toContain('Custom cover: {{ m.thumbnailUrl }}');
    expect(source).toContain('Cover offset: {{ Math.round(m.coverOffsetMs) }}ms');
  });
});
