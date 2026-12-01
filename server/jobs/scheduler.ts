import { publishPostToConnectedNetworks } from '../services/oauthAndSocial.js';
import { zonedLocalToUtcIso } from '../services/timezone.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { evaluateUserTrialStatus } from '../workspaceTemplate.js';
import type { EdgeEnv, PlatformRepository, PruneSummary } from '../types.js';

export interface SchedulerRunSummary {
  checkedUsers: number;
  publishedCount: number;
  failedCount: number;
  expiredTrialsCount: number;
  prunedRecords?: PruneSummary;
  executedAt: string;
}

export interface SchedulerRunOptions {
  onlyUserId?: number;
  pruneExpired?: boolean;
}

export async function runScheduledJobs(
  repo: PlatformRepository,
  env?: EdgeEnv,
  options: SchedulerRunOptions = {}
): Promise<SchedulerRunSummary> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const targetUserIds =
    typeof options.onlyUserId === 'number'
      ? [options.onlyUserId]
      : (await repo.listUsers()).map((u) => u.userId);

  let publishedCount = 0;
  let failedCount = 0;
  let expiredTrialsCount = 0;

  for (const userId of targetUserIds) {
    const user = await repo.getUserById(userId);
    if (!user || user.status !== 'ACTIVE') continue;

    let trialExpired = false;
    if (evaluateUserTrialStatus(user, nowMs)) {
      trialExpired = true;
      expiredTrialsCount += 1;
    }

    const postUpdates: Array<{
      postId: string;
      status: 'PUBLISHED' | 'FAILED';
      notes: string;
      notification: {
        id: string;
        title: string;
        body: string;
        category: 'update' | 'unread';
        createdAt: string;
        read: boolean;
      };
    }> = [];

    for (const post of user.workspace.plannerPosts) {
      if (post.status !== 'SCHEDULED') continue;
      const brand = user.workspace.brands.find((b) => b.blogId === post.blogId);
      const normalizedIso = zonedLocalToUtcIso(post.scheduledAt, brand?.timezone || 'UTC');
      const dueMs = normalizedIso ? Date.parse(normalizedIso) : Number.NaN;
      if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

      const res = await publishPostToConnectedNetworks({
        repo,
        env,
        workspace: user.workspace,
        post
      });

      if (res.allSucceeded) {
        publishedCount += 1;
        postUpdates.push({
          postId: post.id,
          status: 'PUBLISHED',
          notes: post.notes,
          notification: {
            id: `ntf-pub-${post.id}-${Date.now()}`,
            title: 'Scheduled post published',
            body: `"${post.text.slice(0, 64)}" (${res.summaryNote})`,
            category: 'update',
            createdAt: nowIso,
            read: false
          }
        });
      } else {
        failedCount += 1;
        postUpdates.push({
          postId: post.id,
          status: 'FAILED',
          notes: post.notes,
          notification: {
            id: `ntf-fail-${post.id}-${Date.now()}`,
            title: 'Scheduled post failed',
            body: `"${post.text.slice(0, 64)}" failed: ${res.summaryNote}`,
            category: 'unread',
            createdAt: nowIso,
            read: false
          }
        });
      }
    }

    if (trialExpired || postUpdates.length > 0) {
      await runAtomicUserMutation(
        repo,
        user.userId,
        (fresh) => {
          let changed = false;
          if (evaluateUserTrialStatus(fresh, nowMs)) {
            changed = true;
          }
          for (const upd of postUpdates) {
            const targetPost = fresh.workspace.plannerPosts.find((p) => p.id === upd.postId);
            if (targetPost) {
              targetPost.status = upd.status;
              targetPost.notes = upd.notes;
              changed = true;
            }
            if (!fresh.workspace.notifications.some((n) => n.id === upd.notification.id)) {
              fresh.workspace.notifications.unshift(upd.notification);
              changed = true;
            }
          }
          fresh.workspace.notifications = fresh.workspace.notifications.slice(0, 50);
          return { save: changed, value: true };
        }
      );
    }
  }

  let prunedRecords: PruneSummary | undefined;
  if (options.pruneExpired) {
    prunedRecords = await repo.pruneExpiredRecords(90);
  }

  return {
    checkedUsers: targetUserIds.length,
    publishedCount,
    failedCount,
    expiredTrialsCount,
    prunedRecords,
    executedAt: nowIso
  };
}
