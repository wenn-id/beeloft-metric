import type { AutoList, AutoListEntry, PlannerPost } from '../types.js';

export type WriteOrigin = 'session' | 'api_token';

export const TOKEN_SCHEDULE_HOLD_NOTE =
  'Held as DRAFT: created or edited via API token / AI agent. A signed-in human must schedule or approve it before it can publish.';

export const TOKEN_SCHEDULE_HOLD_ERROR =
  'API tokens and AI agents cannot schedule posts for publishing. The post was saved as DRAFT; a signed-in human must schedule it, or approve a review task for this exact revision.';

/**
 * A post whose content or status was last written by an API token / AI agent may only be dispatched
 * by the scheduler when a human browser session approved exactly this revision (approvedRevision is
 * stamped only by the session-only review task approval route). Posts without provenance predate
 * this field and are treated as human-authored so existing queues keep working.
 */
export function scheduledDispatchNeedsHumanApproval(
  post: Pick<PlannerPost, 'lastEditedVia' | 'approvedRevision'>,
  currentRevision: string
): boolean {
  return post.lastEditedVia === 'api_token' && post.approvedRevision !== currentRevision;
}

/** AutoList entries written by a token, or lists last reconfigured by a token, enqueue DRAFT posts only. */
export function autoListEntryNeedsHumanApproval(
  list: Pick<AutoList, 'lastEditedVia'>,
  entry: Pick<AutoListEntry, 'addedVia'>
): boolean {
  return list.lastEditedVia === 'api_token' || entry.addedVia === 'api_token';
}
