import type { AutoList, AutoListEntry, PlannerPost } from '../types.js';

export type WriteOrigin = 'session' | 'api_token';

export const TOKEN_SCHEDULE_HOLD_NOTE =
  'Held as DRAFT: created or edited via API token / AI agent. A signed-in human must schedule or approve it before it can publish.';

export const LEGACY_COVER_RECEIPT_HOLD_NOTE =
  'Held as DRAFT: an earlier delivery of this custom-cover post predates cover-image tracking and could not be verified, so it was not re-sent automatically. Check the destination before publishing again';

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

/**
 * Canonical form of the content an AutoList entry sends to providers. Used to check that the entry
 * a person approves in the browser is the entry that is stored.
 */
export function autoListEntrySnapshot(entry: {
  text?: unknown;
  firstComment?: unknown;
  media?: unknown;
}): string {
  const media = Array.isArray(entry.media) ? entry.media : [];
  return JSON.stringify({
    text: typeof entry.text === 'string' ? entry.text.trim() : '',
    firstComment: typeof entry.firstComment === 'string' ? entry.firstComment.trim() : '',
    // Every stored media field is compared (sorted keys), because the scheduler copies the whole
    // media object into the post, including cover fields that reach providers.
    media: media.map((m) => sortKeysDeep(m))
  });
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => sortKeysDeep(v));
  if (value && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) out[key] = sortKeysDeep(src[key]);
    return out;
  }
  return value;
}
