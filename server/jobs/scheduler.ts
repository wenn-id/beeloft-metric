import { publishPostToConnectedNetworks } from '../services/oauthAndSocial.js';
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
  const nowIso = new Date().toISOString();
  const nowMinute = nowIso.slice(0, 16); // YYYY-MM-DDTHH:mm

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

    let mutated = false;
    if (evaluateUserTrialStatus(user)) {
      mutated = true;
      expiredTrialsCount += 1;
    }
    for (const post of user.workspace.plannerPosts) {
      if (post.status === 'SCHEDULED' && post.scheduledAt.slice(0, 16) <= nowMinute) {
        const res = await publishPostToConnectedNetworks({
          repo,
          env,
          workspace: user.workspace,
          post
        });
        mutated = true;
        if (res.allSucceeded) {
          publishedCount += 1;
          user.workspace.notifications.unshift({
            id: `ntf-pub-${post.id}-${Date.now()}`,
            title: 'Scheduled post published',
            body: `"${post.text.slice(0, 64)}" (${res.summaryNote})`,
            category: 'update',
            createdAt: nowIso,
            read: false
          });
        } else {
          failedCount += 1;
          user.workspace.notifications.unshift({
            id: `ntf-fail-${post.id}-${Date.now()}`,
            title: 'Scheduled post failed',
            body: `"${post.text.slice(0, 64)}" failed: ${res.summaryNote}`,
            category: 'unread',
            createdAt: nowIso,
            read: false
          });
        }
      }
    }

    if (mutated) {
      user.workspace.notifications = user.workspace.notifications.slice(0, 50);
      await repo.saveUser(user);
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
