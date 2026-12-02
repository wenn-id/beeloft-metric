import { randomToken } from '../security/crypto.js';
import { computeNextAutoListRunIso } from '../services/autolistSchedule.js';
import { checkMonthlyPostQuota } from '../services/plannerQuota.js';
import { computePlannerPostRevision, postToRevisionInput } from '../services/plannerRevision.js';
import {
  mergeDeliveryResults,
  processPendingFlowDeliveries,
  publishPostToConnectedNetworks
} from '../services/socialPublish.js';
import { zonedLocalToUtcIso } from '../services/timezone.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { evaluateUserTrialStatus } from '../workspaceTemplate.js';
import type { EdgeEnv, MaintenanceStepSummary, PlatformRepository, PruneSummary } from '../types.js';

export interface SchedulerRunSummary {
  checkedUsers: number;
  publishedCount: number;
  failedCount: number;
  enqueuedAutoListPosts: number;
  expiredTrialsCount: number;
  deliveredFlowReplies?: number;
  failedFlowReplies?: number;
  maintenance?: MaintenanceStepSummary;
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

  let publishedCount = 0;
  let failedCount = 0;
  let enqueuedAutoListPosts = 0;
  let expiredTrialsCount = 0;
  const touchedUserIds = new Set<number>();

  // 0. Advance bounded migration / index backfill / historical telemetry scrub cursors on each cron tick
  let maintenance: MaintenanceStepSummary | undefined;
  if (typeof options.onlyUserId !== 'number') {
    maintenance = await repo.runMaintenanceStep({
      userBatchSize: 20,
      eventBatchSize: 100,
      maxPages: 1,
      maxWorkspaceMutations: 4,
      drainLimit: 10
    });
  }

  // 1. Query ONLY users whose trial or paid subscription term has expired (indexed lookup, no full-table scan)
  const expiredIds = await repo.listExpiredPlanUserIds(nowIso, options.onlyUserId);
  for (const userId of expiredIds) {
    touchedUserIds.add(userId);
    const updated = await runAtomicUserMutation(repo, userId, (fresh) => {
      if (fresh.status !== 'ACTIVE') return { save: false, value: false };
      const changed = evaluateUserTrialStatus(fresh, nowMs);
      return { save: changed, value: changed };
    });
    if (updated?.value) {
      expiredTrialsCount += 1;
    }
  }

  // 1.5. Evaluate due active evergreen AutoLists and enqueue their next post into plannerPosts
  const dueAutoLists = await repo.listDueAutoLists(nowIso, {
    onlyUserId: options.onlyUserId,
    limit: 50
  });
  for (const dueAl of dueAutoLists) {
    touchedUserIds.add(dueAl.userId);
    const enqueued = await runAtomicUserMutation(repo, dueAl.userId, (fresh) => {
      if (fresh.status !== 'ACTIVE') return { save: false, value: false };
      const al = fresh.workspace.autolists.find((item) => item.id === dueAl.autolistId);
      if (!al || !al.active || !al.nextRunAt) return { save: false, value: false };
      const entries = al.entries ?? [];
      if (entries.length === 0) return { save: false, value: false };
      const nextMs = Date.parse(al.nextRunAt);
      if (!Number.isFinite(nextMs) || nextMs > nowMs) return { save: false, value: false };

      const brand = fresh.workspace.brands.find((b) => b.blogId === al.blogId && !b.deleted);
      if (!brand) return { save: false, value: false };

      const quotaCheck = checkMonthlyPostQuota({
        owner: fresh,
        blogId: al.blogId,
        scheduledAt: nowIso,
        targetStatus: 'SCHEDULED'
      });
      if (!quotaCheck.allowed) {
        al.nextRunAt = computeNextAutoListRunIso(al.scheduleRule, brand.timezone || 'UTC', nowMs, nextMs);
        fresh.workspace.notifications.unshift({
          id: `ntf-al-quota-${al.id}-${nowMs}`,
          title: 'AutoList skipped: monthly quota reached',
          body: `AutoList "${al.name}" skipped enqueue because ${quotaCheck.error}`,
          category: 'unread',
          createdAt: nowIso,
          read: false
        });
        fresh.workspace.notifications = fresh.workspace.notifications.slice(0, 50);
        return { save: true, value: false };
      }

      const cursor = Math.max(0, Number(al.cursor) || 0) % entries.length;
      const entry = entries[cursor];
      al.cursor = (cursor + 1) % entries.length;
      al.postsCount = entries.length;
      al.lastRunAt = nowIso;
      al.nextRunAt = computeNextAutoListRunIso(al.scheduleRule, brand.timezone || 'UTC', nowMs, nextMs);

      fresh.workspace.plannerPosts.push({
        id: randomToken('alpost', 5),
        blogId: al.blogId,
        scheduledAt: nowIso,
        text: entry.text,
        firstComment: entry.firstComment || '',
        media: entry.media ? [...entry.media] : [],
        networks: al.networks.length ? [...al.networks] : ['instagram'],
        status: 'SCHEDULED',
        notes: `Enqueued by AutoList "${al.name}"`
      });
      return { save: true, value: true };
    });
    if (enqueued?.value) {
      enqueuedAutoListPosts += 1;
    }
  }

  // 2. Query ONLY due scheduled posts from lightweight index and claim each post atomically before dispatch
  const duePosts = await repo.listDueScheduledPosts(nowIso, {
    onlyUserId: options.onlyUserId,
    staleSeconds: 120,
    limit: 50
  });

  for (const due of duePosts) {
    const claimToken = await repo.claimScheduledPost(due.postId, 120);
    if (!claimToken) continue;

    touchedUserIds.add(due.userId);
    const user = await repo.getUserById(due.userId, { chunks: ['plannerPosts'] });
    if (!user || user.status !== 'ACTIVE') {
      await repo.finalizeScheduledPost(due.postId, claimToken, 'FAILED');
      continue;
    }

    const post = user.workspace.plannerPosts.find((p) => p.id === due.postId);
    if (!post || post.status !== 'SCHEDULED') {
      await repo.finalizeScheduledPost(
        due.postId,
        claimToken,
        post?.status === 'PUBLISHED' ? 'PUBLISHED' : 'FAILED'
      );
      continue;
    }

    const brand = user.workspace.brands.find((b) => b.blogId === post.blogId && !b.deleted);
    if (!brand) {
      // Brand was deleted: never dispatch to external providers; move queued post to held DRAFT
      await runAtomicUserMutation(repo, due.userId, (fresh) => {
        const targetPost = fresh.workspace.plannerPosts.find((p) => p.id === due.postId);
        if (!targetPost || targetPost.status !== 'SCHEDULED') return { save: false, value: false };
        targetPost.status = 'DRAFT';
        targetPost.heldByBrandDelete = true;
        targetPost.notes = 'Held: brand was deleted before scheduled dispatch.';
        return { save: true, value: true };
      });
      await repo.finalizeScheduledPost(due.postId, claimToken, 'FAILED');
      continue;
    }

    const normalizedIso = zonedLocalToUtcIso(post.scheduledAt, brand.timezone || 'UTC');
    const dueMs = normalizedIso ? Date.parse(normalizedIso) : Number.NaN;
    if (!Number.isFinite(dueMs) || dueMs > nowMs) {
      continue;
    }

    // Snapshot the exact post content/media/destinations/schedule being dispatched so a concurrent
    // editor modification while provider calls are in flight is NEVER overwritten as PUBLISHED.
    const dispatchedSnapshot = {
      ...post,
      networks: [...post.networks],
      media: post.media.map((m) => ({ ...m })),
      deliveryResults: post.deliveryResults ? post.deliveryResults.map((d) => ({ ...d })) : undefined
    };
    const dispatchedRevision = await computePlannerPostRevision(postToRevisionInput(dispatchedSnapshot));

    const res = await publishPostToConnectedNetworks({
      repo,
      env,
      workspace: user.workspace,
      post: dispatchedSnapshot,
      onDestinationResult: async (partialResults) => {
        await runAtomicUserMutation(repo, due.userId, async (fresh) => {
          const targetPost = fresh.workspace.plannerPosts.find((p) => p.id === due.postId);
          if (!targetPost) return { save: false, value: false };
          const liveRevision = await computePlannerPostRevision(postToRevisionInput(targetPost));
          if (liveRevision !== dispatchedRevision) {
            // Do not attach dispatched revision receipts onto a newer concurrent draft
            return { save: false, value: false };
          }
          targetPost.deliveryResults = mergeDeliveryResults(targetPost.deliveryResults, partialResults);
          return { save: true, value: true };
        });
      }
    });

    const finalStatus: 'PUBLISHED' | 'FAILED' = res.allSucceeded ? 'PUBLISHED' : 'FAILED';
    const notification = res.allSucceeded
      ? {
          id: `ntf-pub-${post.id}-${Date.now()}`,
          title: 'Scheduled post published',
          body: `"${dispatchedSnapshot.text.slice(0, 64)}" (${res.summaryNote})`,
          category: 'update' as const,
          createdAt: nowIso,
          read: false
        }
      : {
          id: `ntf-fail-${post.id}-${Date.now()}`,
          title: 'Scheduled post failed',
          body: `"${dispatchedSnapshot.text.slice(0, 64)}" failed: ${res.summaryNote}`,
          category: 'unread' as const,
          createdAt: nowIso,
          read: false
        };

    // Persist immediately per post so an interruption never loses completed delivery records,
    // while strictly binding delivery status to the dispatched revision.
    await runAtomicUserMutation(repo, due.userId, async (fresh) => {
      const targetPost = fresh.workspace.plannerPosts.find((p) => p.id === due.postId);
      if (!targetPost) return { save: false, value: false };

      const liveRevision = await computePlannerPostRevision(postToRevisionInput(targetPost));
      const concurrentlyEdited = liveRevision !== dispatchedRevision;

      if (concurrentlyEdited) {
        // Preserve the newer edited draft intact (do NOT mark the edited caption PUBLISHED)
        // and store a separate immutable historical record for the older dispatched revision!
        const revShort = dispatchedRevision.slice(0, 8);
        const receiptPostId = `${targetPost.id}-rev-${revShort}`;
        const existingReceipt = fresh.workspace.plannerPosts.find((p) => p.id === receiptPostId);
        const mergedRevReceipts = mergeDeliveryResults(
          existingReceipt?.deliveryResults ?? dispatchedSnapshot.deliveryResults,
          res.deliveryResults
        );
        if (existingReceipt) {
          existingReceipt.status = finalStatus;
          existingReceipt.notes = res.summaryNote;
          existingReceipt.deliveryResults = mergedRevReceipts;
        } else {
          fresh.workspace.plannerPosts.push({
            ...dispatchedSnapshot,
            id: receiptPostId,
            status: finalStatus,
            notes: `Published earlier revision (${revShort}) while a newer draft edit was saved: ${res.summaryNote}`,
            deliveryResults: mergedRevReceipts
          });
        }
        targetPost.notes = `Earlier revision (${revShort}) was ${finalStatus.toLowerCase()} during edit; this newer draft remains ${targetPost.status}.`;
      } else {
        targetPost.status = finalStatus;
        targetPost.notes = res.summaryNote;
        targetPost.deliveryResults = mergeDeliveryResults(targetPost.deliveryResults, res.deliveryResults);
      }

      for (const dest of res.deliveryResults) {
        if (dest.status !== 'PUBLISHED') continue;
        const topId = concurrentlyEdited
          ? `tp-${targetPost.id}-${dispatchedRevision.slice(0, 8)}-${dest.network}`
          : `tp-${targetPost.id}-${dest.network}`;
        if (!fresh.workspace.topPosts.some((tp) => tp.id === topId)) {
          fresh.workspace.topPosts.unshift({
            id: topId,
            blogId: dispatchedSnapshot.blogId,
            network: dest.network,
            title: dispatchedSnapshot.text.slice(0, 90),
            publishedAt: nowIso.slice(0, 10),
            format: dispatchedSnapshot.media.length > 0 ? dispatchedSnapshot.media[0].type : 'Post',
            impressions: 0,
            reach: 0,
            engagementRate: 0,
            clicks: 0
          });
        }
      }
      fresh.workspace.topPosts = fresh.workspace.topPosts.slice(0, 100);

      if (!fresh.workspace.notifications.some((n) => n.id === notification.id)) {
        fresh.workspace.notifications.unshift(notification);
      }
      fresh.workspace.notifications = fresh.workspace.notifications.slice(0, 50);
      return { save: true, value: true };
    });

    await repo.finalizeScheduledPost(due.postId, claimToken, finalStatus);

    if (res.allSucceeded) publishedCount += 1;
    else failedCount += 1;
  }

  // 3. Process pending / retryable outbound Comment-to-DM automation deliveries from durable outbox
  const flowSummary = await processPendingFlowDeliveries({
    repo,
    env,
    onlyUserId: options.onlyUserId,
    limit: 30,
    nowMs
  });

  let prunedRecords: PruneSummary | undefined;
  const busyUpgradeOrDispatch =
    Boolean(maintenance?.pending) ||
    publishedCount > 0 ||
    failedCount > 0 ||
    flowSummary.attempted > 0;
  if (options.pruneExpired && !busyUpgradeOrDispatch) {
    prunedRecords = await repo.pruneExpiredRecords(90);
  }

  return {
    checkedUsers: typeof options.onlyUserId === 'number' ? 1 : touchedUserIds.size,
    publishedCount,
    failedCount,
    enqueuedAutoListPosts,
    expiredTrialsCount,
    deliveredFlowReplies: flowSummary.delivered,
    failedFlowReplies: flowSummary.failed,
    maintenance,
    prunedRecords,
    executedAt: nowIso
  };
}
