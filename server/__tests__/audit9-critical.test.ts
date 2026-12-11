import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildBrowserTestApp as buildApp,
  installVerificationTokenCapture,
  verifyAndIssueTestApiToken
} from './testBrowserApp.js';
installVerificationTokenCapture();
import { runScheduledJobs } from '../jobs/scheduler.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { lastInviteToken } from './inviteTokenHelper.js';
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
    accessToken: 'tw_live_token_audit9',
    refreshToken: null,
    expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    accountId: 'tw-audit9',
    accountHandle: '@audit9',
    updatedAt: new Date().toISOString()
  });
  const ownerRow = await repo.getUserById(userId);
  if (ownerRow) {
    const brand = ownerRow.workspace.brands.find((b) => b.blogId === blogId);
    if (brand) {
      brand.connections.twitter = {
        ...brand.connections.twitter,
        connected: true,
        verified: true,
        accountId: 'tw-audit9',
        accountHandle: '@audit9',
        lastSync: new Date().toISOString()
      };
      await repo.saveUser(ownerRow);
    }
  }
  return vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(JSON.stringify({ data: { id: 'tweet_audit9' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      })
  );
}

const dueIso = () => new Date(Date.now() - 2 * 60 * 1000).toISOString();

async function setup() {
  const { db } = createSqliteD1Adapter();
  const repo = new D1PlatformRepository(db);
  const app = await buildApp(repo);
  return { repo, app };
}

describe('Audit 9 Critical Findings (#179 SEC-01, #180 SEC-02)', { timeout: 30000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('#179: API token / MCP cannot get a post into the scheduler queue through create, edit, bulk import or run-scheduler', async () => {
    const { repo, app } = await setup();
    const owner = await registerUser(app, 'sec01-owner@beeloft.id', 'SEC01 Owner');
    const fetchSpy = await connectTwitter(repo, owner.userId, owner.blogId);

    // REST create defaults to SCHEDULED; with a token it is stored as DRAFT and stamped server-side
    const created = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: owner.bearer,
      payload: {
        blogId: owner.blogId,
        scheduledAt: dueIso(),
        text: 'Token default-scheduled post',
        networks: ['twitter'],
        createdVia: 'session',
        lastEditedVia: 'session'
      }
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().approvalRequired).toBe(true);
    expect(created.json().data.status).toBe('DRAFT');
    expect(created.json().data.createdVia).toBe('api_token');
    expect(created.json().data.lastEditedVia).toBe('api_token');
    const postId = String(created.json().data.id);

    // A token cannot flip its draft to SCHEDULED either
    const flipped = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: owner.bearer,
      payload: { status: 'SCHEDULED' }
    });
    expect(flipped.statusCode).toBe(200);
    expect(flipped.json().data.status).toBe('DRAFT');

    // Bulk import with SCHEDULED rows is imported as DRAFT for tokens
    const bulk = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/bulk-import',
      headers: owner.bearer,
      payload: {
        blogId: owner.blogId,
        defaultStatus: 'SCHEDULED',
        csv: ['text,scheduledAt,networks,status', '"Token bulk row",2026-01-05T09:00,"x",SCHEDULED'].join('\r\n')
      }
    });
    expect(bulk.statusCode).toBe(200);
    expect(bulk.json().data.importedCount).toBe(1);
    expect(bulk.json().data.approvalRequired).toBe(true);
    expect(bulk.json().data.posts[0].status).toBe('DRAFT');
    expect(bulk.json().data.posts[0].lastEditedVia).toBe('api_token');

    // MCP create_planner_post with status SCHEDULED is saved as DRAFT
    const mcp = await app.inject({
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
            text: 'MCP scheduled attempt',
            scheduledAt: dueIso(),
            networks: ['twitter'],
            status: 'SCHEDULED'
          }
        }
      }
    });
    expect(mcp.json().result.isError).toBe(false);
    expect(mcp.json().result.structuredContent.approvalRequired).toBe(true);
    expect(mcp.json().result.structuredContent.post.status).toBe('DRAFT');
    expect(mcp.json().result.structuredContent.post.lastEditedVia).toBe('api_token');

    // run-scheduler is session-only
    const run = await app.inject({ method: 'POST', url: '/api/v2/planner/run-scheduler', headers: owner.bearer });
    expect(run.statusCode).toBe(403);
    expect(run.json().code).toBe('HUMAN_SESSION_REQUIRED');

    const summary = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    expect(summary.publishedCount).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    const posts = (await repo.getUserById(owner.userId))!.workspace.plannerPosts;
    expect(posts).toHaveLength(3);
    expect(posts.every((p) => p.status === 'DRAFT')).toBe(true);

    await app.close();
  });

  it('#179: scheduler holds a token-written SCHEDULED post with no human-approved revision, and a token edit unschedules a human post', async () => {
    const { repo, app } = await setup();
    const owner = await registerUser(app, 'sec01-gate@beeloft.id', 'SEC01 Gate');
    const fetchSpy = await connectTwitter(repo, owner.userId, owner.blogId);

    const mk = async (text: string, scheduledAt: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v2/planner/posts',
        headers: { cookie: owner.cookie },
        payload: { blogId: owner.blogId, scheduledAt, text, networks: ['twitter'] }
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.status).toBe('SCHEDULED');
      expect(res.json().data.lastEditedVia).toBe('session');
      return String(res.json().data.id);
    };
    const forcedId = await mk('Forced token provenance', dueIso());
    const editedId = await mk('Human post edited by token', new Date(Date.now() + 3600_000).toISOString());

    // Defence in depth: even if a token-written post reaches SCHEDULED in storage, dispatch refuses it
    const stored = (await repo.getUserById(owner.userId))!;
    stored.workspace.plannerPosts.find((p) => p.id === forcedId)!.lastEditedVia = 'api_token';
    await repo.saveUser(stored);

    // A token edit to a human-scheduled post returns it to DRAFT
    const tokenEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${editedId}`,
      headers: owner.bearer,
      payload: { text: 'Rewritten by token', scheduledAt: dueIso() }
    });
    expect(tokenEdit.statusCode).toBe(200);
    expect(tokenEdit.json().data.status).toBe('DRAFT');
    expect(tokenEdit.json().data.lastEditedVia).toBe('api_token');

    const summary = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    expect(summary.publishedCount).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    const after = (await repo.getUserById(owner.userId))!;
    expect(after.workspace.plannerPosts.find((p) => p.id === forcedId)?.status).toBe('DRAFT');
    expect(after.workspace.plannerPosts.find((p) => p.id === editedId)?.status).toBe('DRAFT');
    expect(after.workspace.notifications.some((n) => n.title === 'Scheduled post held for approval')).toBe(true);

    // The held post does not come back on the next tick
    const again = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    expect(again.publishedCount).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();

    await app.close();
  });

  it('#179: human session scheduling, legacy posts without provenance, and human-approved token drafts still publish', async () => {
    const { repo, app } = await setup();
    const owner = await registerUser(app, 'sec01-human@beeloft.id', 'SEC01 Human');
    await connectTwitter(repo, owner.userId, owner.blogId);

    // 1. Human creates + schedules in a browser session -> published by the scheduler as before
    const human = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: { blogId: owner.blogId, scheduledAt: dueIso(), text: 'Human scheduled post', networks: ['twitter'] }
    });
    expect(human.statusCode).toBe(200);
    expect(human.json().approvalRequired).toBeUndefined();
    const humanId = String(human.json().data.id);

    // 2. Legacy post stored before this change (no createdVia / lastEditedVia) keeps publishing
    const legacy = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: { blogId: owner.blogId, scheduledAt: dueIso(), text: 'Legacy scheduled post', networks: ['twitter'] }
    });
    const legacyId = String(legacy.json().data.id);
    const stored = (await repo.getUserById(owner.userId))!;
    const legacyPost = stored.workspace.plannerPosts.find((p) => p.id === legacyId)!;
    delete legacyPost.createdVia;
    delete legacyPost.lastEditedVia;
    await repo.saveUser(stored);

    // 3. Token creates a draft, requests review; a human session approves -> SCHEDULED -> published
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: owner.bearer,
      payload: {
        blogId: owner.blogId,
        scheduledAt: dueIso(),
        text: 'Token draft approved by human',
        networks: ['twitter'],
        status: 'DRAFT'
      }
    });
    expect(draft.statusCode).toBe(200);
    const draftId = String(draft.json().data.id);
    const task = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: owner.bearer,
      payload: {
        blogId: owner.blogId,
        postId: draftId,
        postText: 'Token draft approved by human',
        network: 'twitter',
        scheduledAt: draft.json().data.scheduledAt
      }
    });
    expect(task.statusCode).toBe(200);
    expect(task.json().data.requestedVia).toBe('api_token');
    const taskId = String(task.json().data.id);

    const selfApprove = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: owner.bearer,
      payload: { status: 'APPROVED' }
    });
    expect(selfApprove.statusCode).toBe(403);

    const approve = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    expect(approve.statusCode).toBe(200);
    const approved = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === draftId)!;
    expect(approved.status).toBe('SCHEDULED');
    expect(approved.lastEditedVia).toBe('api_token');
    expect(approved.approvedRevision).toBeTruthy();

    // Manual run from a browser session still works
    const run = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/run-scheduler',
      headers: { cookie: owner.cookie }
    });
    expect(run.statusCode).toBe(200);
    expect(run.json().data.publishedCount).toBe(3);

    const posts = (await repo.getUserById(owner.userId))!.workspace.plannerPosts;
    for (const id of [humanId, legacyId, draftId]) {
      expect(posts.find((p) => p.id === id)?.status).toBe('PUBLISHED');
    }

    await app.close();
  });

  it('#179: AutoLists written by a token enqueue held DRAFTs, while session-managed AutoLists still enqueue and publish', async () => {
    const { repo, app } = await setup();
    const owner = await registerUser(app, 'sec01-autolist@beeloft.id', 'SEC01 AutoList');
    const fetchSpy = await connectTwitter(repo, owner.userId, owner.blogId);
    const pastRun = new Date(Date.now() - 60_000).toISOString();
    const farFuture = new Date(Date.now() + 30 * 86400_000).toISOString();

    const mkList = (headers: Record<string, string>, name: string, nextRunAt: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v2/planner/autolists',
        headers,
        payload: {
          blogId: owner.blogId,
          name,
          networks: ['twitter'],
          nextRunAt,
          entries: [{ text: `${name} entry` }]
        }
      });

    const tokenList = await mkList(owner.bearer, 'Token list', pastRun);
    expect(tokenList.statusCode).toBe(200);
    expect(tokenList.json().data.lastEditedVia).toBe('api_token');

    const humanList = await mkList({ cookie: owner.cookie }, 'Human list', pastRun);
    expect(humanList.statusCode).toBe(200);
    expect(humanList.json().data.lastEditedVia).toBe('session');

    // Human list with one entry appended by a token: only that entry is held
    const mixedList = await mkList({ cookie: owner.cookie }, 'Mixed list', farFuture);
    const mixedId = String(mixedList.json().data.id);
    const addEntry = await app.inject({
      method: 'POST',
      url: `/api/v2/planner/autolists/${mixedId}/entries`,
      headers: owner.bearer,
      payload: { text: 'Token appended entry' }
    });
    expect(addEntry.statusCode).toBe(200);
    expect(addEntry.json().entry.addedVia).toBe('api_token');
    expect(addEntry.json().data.lastEditedVia).toBe('session');

    const summary = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    expect(summary.enqueuedAutoListPosts).toBe(2);
    const posts = (await repo.getUserById(owner.userId))!.workspace.plannerPosts;
    const fromToken = posts.find((p) => p.text === 'Token list entry')!;
    expect(fromToken.status).toBe('DRAFT');
    expect(fromToken.lastEditedVia).toBe('api_token');
    // The session-managed list is enqueued as SCHEDULED and dispatched in the same tick, as before
    expect(posts.find((p) => p.text === 'Human list entry')?.status).toBe('PUBLISHED');
    expect(summary.publishedCount).toBe(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // A token re-pointing a human list taints it; a human re-saving it clears the list-level hold
    const tokenPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/autolists/${String(humanList.json().data.id)}`,
      headers: owner.bearer,
      payload: { networks: ['twitter', 'linkedin'] }
    });
    expect(tokenPatch.json().data.lastEditedVia).toBe('api_token');
    const humanPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/autolists/${String(humanList.json().data.id)}`,
      headers: { cookie: owner.cookie },
      payload: { networks: ['twitter'] }
    });
    expect(humanPatch.json().data.lastEditedVia).toBe('session');

    await app.close();
  });

  it('#180: invite and member removal are session-only, the invite response carries no token, and role/kind are allow-listed', async () => {
    const { repo, app } = await setup();
    const owner = await registerUser(app, 'sec02-owner@beeloft.id', 'SEC02 Owner');

    const invitePayload = {
      name: 'Shadow Reviewer',
      email: 'sec02-shadow@beeloft.id',
      role: 'EDITOR',
      assignedBrands: [owner.blogId]
    };
    const tokenInvite = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: owner.bearer,
      payload: invitePayload
    });
    expect(tokenInvite.statusCode).toBe(403);
    expect(tokenInvite.json().code).toBe('HUMAN_SESSION_REQUIRED');
    expect((await repo.getUserById(owner.userId))!.workspace.teamMembers.some((m) => m.email === invitePayload.email)).toBe(false);

    for (const bad of [{ role: 'OWNER' }, { role: 'SUPERADMIN' }, { kind: 'root' }]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v2/user-management/invite',
        headers: { cookie: owner.cookie },
        payload: { ...invitePayload, ...bad }
      });
      expect(res.statusCode).toBe(400);
    }

    const invite = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: owner.cookie },
      payload: invitePayload
    });
    expect(invite.statusCode).toBe(200);
    expect(invite.json().data.role).toBe('EDITOR');
    expect(invite.json().inviteUrl).toBeUndefined();
    const inviteToken = lastInviteToken();
    expect(invite.body).not.toContain(inviteToken);
    expect(invite.body).not.toContain('activate-collaborator');
    const memberId = String(invite.json().data.id);

    // Member removal (both routes) refuses API tokens and still works from a browser session
    const tokenRemove = await app.inject({
      method: 'DELETE',
      url: `/api/v2/user-management/${memberId}`,
      headers: owner.bearer
    });
    expect(tokenRemove.statusCode).toBe(403);
    expect(tokenRemove.json().code).toBe('HUMAN_SESSION_REQUIRED');
    const tokenRemoveByUser = await app.inject({
      method: 'DELETE',
      url: '/api/v2/user-management/by-user/999999',
      headers: owner.bearer
    });
    expect(tokenRemoveByUser.statusCode).toBe(403);
    expect(tokenRemoveByUser.json().code).toBe('HUMAN_SESSION_REQUIRED');
    expect((await repo.getUserById(owner.userId))!.workspace.teamMembers.some((m) => m.id === memberId)).toBe(true);

    const sessionRemove = await app.inject({
      method: 'DELETE',
      url: `/api/v2/user-management/${memberId}`,
      headers: { cookie: owner.cookie }
    });
    expect(sessionRemove.statusCode).toBe(200);
    expect((await repo.getUserById(owner.userId))!.workspace.teamMembers.some((m) => m.id === memberId)).toBe(false);

    await app.close();
  });

  it('#180: a collaborator who joined after a token-raised request cannot approve it; the owner and earlier collaborators can', async () => {
    const { repo, app } = await setup();
    const owner = await registerUser(app, 'sec02-approve@beeloft.id', 'SEC02 Approver');

    const inviteAndAccept = async (email: string, name: string) => {
      const inv = await app.inject({
        method: 'POST',
        url: '/api/v2/user-management/invite',
        headers: { cookie: owner.cookie },
        payload: { name, email, role: 'EDITOR', assignedBrands: [owner.blogId] }
      });
      expect(inv.statusCode).toBe(200);
      const acc = await app.inject({
        method: 'POST',
        url: '/api/v2/auth/accept-invite',
        payload: { token: lastInviteToken(), password: 'Password123!' }
      });
      expect(acc.statusCode).toBe(200);
      return extractCookie(acc.headers['set-cookie']);
    };

    const earlyCookie = await inviteAndAccept('sec02-early@beeloft.id', 'Early Editor');
    await new Promise((resolve) => setTimeout(resolve, 15));

    const requestReview = async (text: string) => {
      const draft = await app.inject({
        method: 'POST',
        url: '/api/v2/planner/posts',
        headers: owner.bearer,
        payload: {
          blogId: owner.blogId,
          scheduledAt: '2027-03-01T10:00:00.000Z',
          text,
          networks: ['linkedin'],
          status: 'DRAFT'
        }
      });
      expect(draft.statusCode).toBe(200);
      const task = await app.inject({
        method: 'POST',
        url: '/api/v2/tasks',
        headers: owner.bearer,
        payload: {
          blogId: owner.blogId,
          postId: String(draft.json().data.id),
          postText: text,
          network: 'linkedin',
          scheduledAt: draft.json().data.scheduledAt
        }
      });
      expect(task.statusCode).toBe(200);
      return { postId: String(draft.json().data.id), taskId: String(task.json().data.id) };
    };
    const first = await requestReview('Token request one');
    const second = await requestReview('Token request two');
    const third = await requestReview('Token request three');
    await new Promise((resolve) => setTimeout(resolve, 15));

    const lateCookie = await inviteAndAccept('sec02-late@beeloft.id', 'Late Editor');

    const approveAs = (cookie: string, taskId: string) =>
      app.inject({
        method: 'PATCH',
        url: `/api/v2/tasks/${taskId}`,
        headers: { cookie },
        payload: { status: 'APPROVED' }
      });
    const statusOf = async (postId: string) =>
      (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find((p) => p.id === postId)?.status;

    const late = await approveAs(lateCookie, first.taskId);
    expect(late.statusCode).toBe(403);
    expect(late.json().code).toBe('REVIEWER_NOT_ELIGIBLE');
    expect(await statusOf(first.postId)).toBe('DRAFT');

    const early = await approveAs(earlyCookie, second.taskId);
    expect(early.statusCode).toBe(200);
    expect(await statusOf(second.postId)).toBe('SCHEDULED');

    const byOwner = await approveAs(owner.cookie, third.taskId);
    expect(byOwner.statusCode).toBe(200);
    expect(await statusOf(third.postId)).toBe('SCHEDULED');

    // Requests raised from a human browser session are unaffected by the join-date rule
    const humanDraft = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: '2027-03-02T10:00:00.000Z',
        text: 'Human request',
        networks: ['linkedin'],
        status: 'DRAFT'
      }
    });
    const humanTask = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId: String(humanDraft.json().data.id),
        postText: 'Human request',
        network: 'linkedin',
        scheduledAt: humanDraft.json().data.scheduledAt
      }
    });
    expect(humanTask.statusCode).toBe(200);
    expect(humanTask.json().data.requestedVia).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 15));
    const newestCookie = await inviteAndAccept('sec02-newest@beeloft.id', 'Newest Editor');
    const humanApprove = await approveAs(newestCookie, String(humanTask.json().data.id));
    expect(humanApprove.statusCode).toBe(200);

    await app.close();
  });
});
