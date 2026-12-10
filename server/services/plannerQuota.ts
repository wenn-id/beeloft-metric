import { PLAN_QUOTAS } from '../workspaceTemplate.js';
import { zonedLocalToUtcIso } from './timezone.js';
import type { PlannerPost, UserAccountRow } from '../types.js';

export type MonthlyQuotaCheckResult =
  | { allowed: true }
  | {
      allowed: false;
      error: string;
      targetMonth: string;
      used: number;
      limit: number;
    };

function resolvePostMonthKey(scheduledAt: string, brandTimeZone: string): string {
  const normalizedUtc = zonedLocalToUtcIso(scheduledAt, brandTimeZone) || scheduledAt;
  const match = /^(\d{4}-\d{2})/.exec(normalizedUtc.trim());
  if (match) return match[1];
  const parsedMs = Date.parse(normalizedUtc);
  if (Number.isFinite(parsedMs)) {
    return new Date(parsedMs).toISOString().slice(0, 7);
  }
  return new Date().toISOString().slice(0, 7);
}

/**
 * Enforces monthly publishing/scheduling quotas strictly against the target scheduled month
 * (not the submission wall-clock month) and excludes DRAFT posts until they are scheduled/published.
 */
export function checkMonthlyPostQuota(params: {
  owner: UserAccountRow;
  blogId: number;
  scheduledAt: string;
  targetStatus: PlannerPost['status'];
  excludePostId?: string;
}): MonthlyQuotaCheckResult {
  const quota = PLAN_QUOTAS[params.owner.plan];
  if (params.owner.role === 'ADMIN' || quota.monthlyScheduledPostLimit === null) {
    return { allowed: true };
  }
  if (params.targetStatus === 'DRAFT') {
    return { allowed: true };
  }

  const brandTzById = new Map<number, string>();
  for (const b of params.owner.workspace.brands) {
    brandTzById.set(b.blogId, b.timezone || 'UTC');
  }
  const targetTz = brandTzById.get(params.blogId) || 'UTC';
  const targetMonth = resolvePostMonthKey(params.scheduledAt, targetTz);

  let used = 0;
  for (const p of params.owner.workspace.plannerPosts) {
    if (params.excludePostId && p.id === params.excludePostId) continue;
    if (p.status === 'DRAFT' || p.receiptCheckpoint) continue;
    const postMonth = resolvePostMonthKey(p.scheduledAt, brandTzById.get(p.blogId) || 'UTC');
    if (postMonth === targetMonth) {
      used += 1;
    }
  }

  if (used >= quota.monthlyScheduledPostLimit) {
    return {
      allowed: false,
      targetMonth,
      used,
      limit: quota.monthlyScheduledPostLimit,
      error: `Monthly post limit (${quota.monthlyScheduledPostLimit}) for ${targetMonth} reached on ${quota.label} plan. Upgrade to schedule more posts.`
    };
  }
  return { allowed: true };
}
