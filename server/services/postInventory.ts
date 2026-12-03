import type { BeeloftDatabase, Brand, EvolutionPostRow, NetworkKey, PostDeliveryResult, PostInventoryState } from '../types.js';
import { connectedAccountKey } from './metricAccounts.js';
import { getNetworkSnapshot } from './metricSnapshots.js';
import { buildUnmeasuredPostRow } from './postMetrics.js';
import { localDateOf } from './reportingDay.js';

/**
 * Publication inventory: one row per (brand, provider account, network, provider post).
 *
 * - A planner delivery receipt and the same post imported later from the provider are ONE row,
 *   matched by the provider's post ID.
 * - Rows of different brands never share an identity, even when two brands connect the same account.
 * - Retention is per brand and channel, never one workspace-wide list, so activity on one brand
 *   cannot evict another brand's posts.
 */

/** Networks whose connector imports a dated post inventory. */
export const POST_INVENTORY_NETWORKS: NetworkKey[] = [
  'instagram',
  'facebook',
  'youtube',
  'twitter',
  'tiktok',
  'bluesky',
  'threads',
  'twitch'
];

/** Rows kept per brand and channel (newest first). */
export const POST_ROWS_PER_CHANNEL = 60;
/** Safety ceiling for one workspace document; trimming is spread fairly and never empties a channel. */
export const POST_ROWS_WORKSPACE_CEILING = 360;
export const POST_ROWS_CHANNEL_FLOOR = 15;

const EXT_ID = /^ext-[a-z]+-(.+)$/;

/** Provider post ID of a row. Imported rows written before the field existed carry it in their id. */
export function providerPostIdOf(row: Pick<EvolutionPostRow, 'id' | 'providerPostId'>): string | undefined {
  if (typeof row.providerPostId === 'string' && row.providerPostId) return row.providerPostId;
  const m = EXT_ID.exec(row.id);
  return m ? m[1] : undefined;
}

/** Publication instant of a row (date-only legacy rows resolve to their UTC midnight). */
export function postInstant(row: Pick<EvolutionPostRow, 'publishedAt' | 'publishedTime'>): string {
  if (row.publishedTime && Number.isFinite(Date.parse(row.publishedTime))) return row.publishedTime;
  return `${row.publishedAt.slice(0, 10)}T00:00:00.000Z`;
}

/** Publication day in the brand's reporting timezone (legacy date-only rows keep their stored date). */
export function postLocalDate(
  row: Pick<EvolutionPostRow, 'publishedAt' | 'publishedTime'>,
  timeZone?: string | null
): string {
  if (row.publishedTime && Number.isFinite(Date.parse(row.publishedTime))) {
    return localDateOf(Date.parse(row.publishedTime), timeZone);
  }
  return row.publishedAt.slice(0, 10);
}

function sameAccount(a: string | undefined, b: string | undefined): boolean {
  return !a || !b || a === b;
}

function isUnmeasuredReceipt(row: EvolutionPostRow): boolean {
  return row.metricsSource === 'published_not_yet_measured';
}

function findExistingIndex(rows: EvolutionPostRow[], incoming: EvolutionPostRow): number {
  const pid = providerPostIdOf(incoming);
  if (pid) {
    const byProvider = rows.findIndex(
      (row) =>
        row.blogId === incoming.blogId &&
        row.network === incoming.network &&
        providerPostIdOf(row) === pid &&
        sameAccount(row.accountId, incoming.accountId)
    );
    if (byProvider >= 0) return byProvider;
  }
  return rows.findIndex(
    (row) =>
      row.blogId === incoming.blogId &&
      row.network === incoming.network &&
      row.id === incoming.id &&
      sameAccount(row.accountId, incoming.accountId)
  );
}

function bucketKey(row: Pick<EvolutionPostRow, 'blogId' | 'network'>): string {
  return `${row.blogId}|${row.network}`;
}

/**
 * Applies the retention bounds and records, per trimmed brand/channel, the oldest instant still
 * retained, so a ranking over an older window is reported as incomplete instead of silently short.
 */
function trimPostRows(workspace: BeeloftDatabase): void {
  const buckets = new Map<string, EvolutionPostRow[]>();
  for (const row of workspace.topPosts) {
    const key = bucketKey(row);
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  const trimmed = new Set<string>();
  let total = 0;
  for (const [key, list] of buckets) {
    list.sort((a, b) => postInstant(b).localeCompare(postInstant(a)));
    if (list.length > POST_ROWS_PER_CHANNEL) {
      list.length = POST_ROWS_PER_CHANNEL;
      trimmed.add(key);
    }
    total += list.length;
  }
  while (total > POST_ROWS_WORKSPACE_CEILING) {
    let largestKey: string | null = null;
    let largest = POST_ROWS_CHANNEL_FLOOR;
    for (const [key, list] of buckets) {
      if (list.length > largest) {
        largest = list.length;
        largestKey = key;
      }
    }
    if (!largestKey) break;
    buckets.get(largestKey)!.pop();
    trimmed.add(largestKey);
    total -= 1;
  }
  for (const key of trimmed) {
    const list = buckets.get(key)!;
    const oldest = list[list.length - 1];
    if (!oldest) continue;
    const state = getPostInventoryState(workspace, oldest.blogId, oldest.network, true)!;
    const retainedFrom = postInstant(oldest);
    if (!state.retainedFrom || retainedFrom > state.retainedFrom) state.retainedFrom = retainedFrom;
  }
  workspace.topPosts = Array.from(buckets.values())
    .flat()
    .sort((a, b) => postInstant(b).localeCompare(postInstant(a)));
}

/**
 * Keyed merge of observed posts into the inventory. An imported observation replaces the earlier
 * row of the same provider post (keeping the planner link); an unmeasured receipt never replaces
 * measurements that were already imported.
 */
export function mergePostRows(workspace: BeeloftDatabase, incoming: EvolutionPostRow[]): void {
  if (incoming.length === 0) return;
  const rows = workspace.topPosts;
  for (const row of incoming) {
    const idx = findExistingIndex(rows, row);
    if (idx < 0) {
      rows.push(row);
      continue;
    }
    const prev = rows[idx];
    const carried = {
      plannerPostId: row.plannerPostId ?? prev.plannerPostId,
      accountId: row.accountId ?? prev.accountId,
      providerPostId: row.providerPostId ?? prev.providerPostId,
      publishedTime: row.publishedTime ?? prev.publishedTime
    };
    const base = isUnmeasuredReceipt(row) && !isUnmeasuredReceipt(prev) ? prev : row;
    const merged: EvolutionPostRow = { ...base };
    for (const [field, value] of Object.entries(carried)) {
      if (value !== undefined) (merged as unknown as Record<string, unknown>)[field] = value;
    }
    rows[idx] = merged;
  }
  trimPostRows(workspace);
}

/** Stamps identity on rows a connector just observed, then merges them. */
export function storeObservedPosts(
  workspace: BeeloftDatabase,
  brand: Brand,
  network: NetworkKey,
  rows: EvolutionPostRow[]
): void {
  const accountId = connectedAccountKey(brand, network);
  mergePostRows(
    workspace,
    rows.map((row) => {
      const providerPostId = providerPostIdOf(row);
      return {
        ...row,
        ...(accountId ? { accountId } : {}),
        ...(providerPostId ? { providerPostId } : {})
      };
    })
  );
}

/**
 * Records the successful channel deliveries of one planner post. Each delivery is one inventory
 * row carrying the provider's post ID from the receipt, so a later import of the same post merges
 * into it instead of creating a second row.
 */
export function recordPublishedDeliveries(
  workspace: BeeloftDatabase,
  params: {
    blogId: number;
    plannerPostId: string;
    /** Row id stem; `-<network>` is appended (kept compatible with rows written before). */
    rowIdStem: string;
    text: string;
    media: Array<{ type: string }>;
    deliveries: PostDeliveryResult[];
    fallbackIso: string;
  }
): void {
  const published = params.deliveries.filter((d) => d.status === 'PUBLISHED');
  if (published.length === 0) return;
  const brand = workspace.brands.find((b) => b.blogId === params.blogId);
  const observedAt = new Date().toISOString();
  const rows = published.map((dest) => {
    const publishedTime = dest.attemptedAt && Number.isFinite(Date.parse(dest.attemptedAt)) ? dest.attemptedAt : params.fallbackIso;
    const accountId = connectedAccountKey(brand, dest.network);
    const row = buildUnmeasuredPostRow(
      {
        id: `${params.rowIdStem}-${dest.network}`,
        blogId: params.blogId,
        network: dest.network,
        title: params.text.slice(0, 90),
        publishedAt: publishedTime.slice(0, 10),
        format: params.media.length > 0 ? params.media[0].type : 'Post'
      },
      observedAt
    );
    row.publishedTime = publishedTime;
    row.plannerPostId = params.plannerPostId;
    if (dest.providerPostId) row.providerPostId = String(dest.providerPostId);
    if (accountId) row.accountId = accountId;
    return row;
  });
  mergePostRows(workspace, rows);
}

export function getPostInventoryState(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  create = false
): PostInventoryState | undefined {
  if (!create) return workspace.metricSnapshots?.[String(blogId)]?.[network]?.postInventory;
  const snap = getNetworkSnapshot(workspace, blogId, network);
  if (!snap.postInventory) {
    snap.postInventory = { coveredFrom: null, newestSeen: null, cursor: null, complete: false, updatedAt: new Date().toISOString() };
  }
  return snap.postInventory;
}

/**
 * Inventory rows of a brand (optionally one channel) published inside the brand-local window.
 * Returned copies carry the brand-local publication day in `publishedAt`.
 */
export function selectPostsPublishedInWindow(
  workspace: BeeloftDatabase,
  brand: Brand,
  network: NetworkKey | null,
  dateFrom: string,
  dateTo: string
): EvolutionPostRow[] {
  const out: EvolutionPostRow[] = [];
  for (const row of workspace.topPosts) {
    if (row.blogId !== brand.blogId) continue;
    if (network && row.network !== network) continue;
    const day = postLocalDate(row, brand.timezone);
    if (day < dateFrom || day > dateTo) continue;
    out.push({ ...row, publishedAt: day });
  }
  return out;
}
