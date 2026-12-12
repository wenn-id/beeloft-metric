import { mergePostInventoryRows, providerPostIdOf } from './postInventory.js';
import { brandDayOfTimestamp } from './reportingDay.js';
import type {
  BeeloftDatabase,
  Brand,
  CampaignDashboardItem,
  EvolutionPostRow,
  HashtagTrack,
  NetworkKey
} from '../types.js';

/**
 * Campaign and hashtag trackers are computed when they are read, never frozen when they are
 * created:
 *
 * - a tag matches a post only as an exact hashtag token (`#sale` is not `#sales`, and the word
 *   `wholesale` is no tag at all);
 * - only successful publications count (a delivery receipt with status PUBLISHED, or a PUBLISHED
 *   post saved before receipts existed), on the networks and inside the dates the tracker names;
 * - impressions and clicks are the provider-measured values of exactly those publications, joined
 *   through stable ids (planner post id / provider post id). Nothing measured = null, not zero.
 */

/** `#Sale`, `sale`, ` #SALE ` -> `sale`. Empty when nothing is left. */
export function normalizeTag(raw: string | null | undefined): string {
  return String(raw ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/^#+/, '')
    .toLowerCase();
}

const HASHTAG_RE = /#([\p{L}\p{N}_]+)/gu;

/** The distinct, normalised hashtag tokens of a text. */
export function extractHashtagTokens(text: string | null | undefined): Set<string> {
  const tokens = new Set<string>();
  for (const match of String(text ?? '').normalize('NFKC').matchAll(HASHTAG_RE)) {
    tokens.add(match[1].toLowerCase());
  }
  return tokens;
}

interface TaggedPublication {
  plannerPostId: string;
  network: NetworkKey;
  /** Publication day in the brand's reporting timezone. */
  day: string;
  /** Provider-measured values of this publication; null = not measured. */
  impressions: number | null;
  clicks: number | null;
}

/**
 * One pass over the brand's planner records (trash included: a publication is an immutable fact)
 * and its post rows: every successful publication, indexed by each hashtag token of its post.
 */
export function indexTaggedPublications(
  workspace: BeeloftDatabase,
  brand: Brand,
  extraPosts?: EvolutionPostRow[]
): Map<string, TaggedPublication[]> {
  const blogId = brand.blogId;
  // Post rows by the stable ids a delivery shares with them.
  const rowByPlanner = new Map<string, EvolutionPostRow>();
  const rowByProviderId = new Map<string, EvolutionPostRow>();
  const legacyRows: EvolutionPostRow[] = [];
  for (const row of mergePostInventoryRows(workspace.topPosts ?? [], extraPosts)) {
    if (row.blogId !== blogId) continue;
    if (row.plannerPostId) rowByPlanner.set(`${row.network}|${row.plannerPostId}`, row);
    const pid = providerPostIdOf(row);
    if (pid) rowByProviderId.set(`${row.network}|${pid}`, row);
    if (!row.plannerPostId && row.id.startsWith('tp-')) legacyRows.push(row);
  }
  const findRow = (plannerPostId: string, network: NetworkKey, providerPostId?: string): EvolutionPostRow | undefined =>
    (providerPostId ? rowByProviderId.get(`${network}|${providerPostId}`) : undefined) ??
    rowByPlanner.get(`${network}|${plannerPostId}`) ??
    legacyRows.find((r) => r.network === network && r.id.startsWith(`tp-${plannerPostId}-`) && r.id.endsWith(`-${network}`));

  const index = new Map<string, TaggedPublication[]>();
  const seen = new Set<string>();
  // Provider posts already reported by a current receipt on some planner record (the active post
  // or one of its revision records), so the same delivery kept as history is not counted twice.
  const currentDeliveryIds = new Set<string>();
  for (const post of [...(workspace.plannerPosts ?? []), ...(workspace.deletedPosts ?? [])]) {
    if (post.blogId !== blogId || !Array.isArray(post.deliveryResults)) continue;
    for (const r of post.deliveryResults) {
      const pid = (r.providerPostId || '').trim();
      if (r.status === 'PUBLISHED' && pid) currentDeliveryIds.add(`${r.network}|${pid}`);
    }
  }
  for (const post of [...(workspace.plannerPosts ?? []), ...(workspace.deletedPosts ?? [])]) {
    if (post.blogId !== blogId) continue;
    const tokens = extractHashtagTokens(`${post.text ?? ''}\n${post.firstComment ?? ''}`);
    if (tokens.size === 0) continue;
    const receipts = Array.isArray(post.deliveryResults) ? post.deliveryResults : [];
    const publications: Array<{
      network: NetworkKey;
      at: string;
      providerPostId?: string;
      /** Set for a confirmed delivery to an earlier provider account kept as history. */
      supersededIdentity?: string;
    }> = [];
    if (receipts.length > 0) {
      for (const r of receipts) {
        if (r.status === 'PUBLISHED') publications.push({ network: r.network, at: r.attemptedAt, providerPostId: r.providerPostId });
        // A confirmed delivery to an earlier account stays a publication after a retry to another
        // account replaced it as the current result (whatever that current result is).
        for (const h of r.supersededAccountReceipts ?? []) {
          if (h.status !== 'PUBLISHED') continue;
          const historyPid = (h.providerPostId || '').trim();
          const historyAccount = (h.accountId || '').trim();
          if (historyPid ? currentDeliveryIds.has(`${h.network}|${historyPid}`) : !historyAccount) continue;
          publications.push({
            network: h.network,
            at: h.attemptedAt,
            providerPostId: h.providerPostId,
            supersededIdentity: historyPid ? `pid:${historyPid}` : `acct:${historyAccount}`
          });
        }
      }
    } else if (post.status === 'PUBLISHED') {
      // Published before receipts were recorded: one publication per targeted channel.
      for (const network of post.networks) publications.push({ network, at: post.scheduledAt });
    }
    for (const pub of publications) {
      // Current results keep one entry per post and channel; history is one entry per delivery.
      // History with a provider post id is one delivery wherever it is recorded, so its key is not
      // tied to the planner record that happens to carry it.
      const key = pub.supersededIdentity
        ? pub.supersededIdentity.startsWith('pid:')
          ? `history|${pub.network}|${pub.supersededIdentity}`
          : `${post.id}|${pub.network}|${pub.supersededIdentity}`
        : `${post.id}|${pub.network}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const day = brandDayOfTimestamp(pub.at, brand.timezone);
      if (!day) continue;
      // History is matched to its own provider post only: the planner-id fallback would attach the
      // current account's row (and its measured values) to the earlier account's delivery.
      const row = pub.supersededIdentity
        ? pub.providerPostId
          ? rowByProviderId.get(`${pub.network}|${pub.providerPostId}`)
          : undefined
        : findRow(post.id, pub.network, pub.providerPostId);
      const entry: TaggedPublication = {
        plannerPostId: post.id,
        network: pub.network,
        day,
        impressions: typeof row?.impressions === 'number' ? row.impressions : null,
        clicks: typeof row?.clicks === 'number' ? row.clicks : null
      };
      for (const token of tokens) {
        const list = index.get(token);
        if (list) list.push(entry);
        else index.set(token, [entry]);
      }
    }
  }
  return index;
}

export interface TrackerFigures {
  /** Distinct planner posts with at least one matching successful publication. */
  postsCount: number;
  /** Sum over the matching publications whose value the provider measured; null when none did. */
  impressions: number | null;
  clicks: number | null;
  /** Matching channel publications, and how many of them carry a measured value. */
  publications: number;
  impressionsMeasuredPublications: number;
  clicksMeasuredPublications: number;
  computedAt: string;
}

function summarize(matches: TaggedPublication[], computedAt: string): TrackerFigures {
  let impressions: number | null = null;
  let clicks: number | null = null;
  let impressionsMeasured = 0;
  let clicksMeasured = 0;
  for (const m of matches) {
    if (m.impressions !== null) {
      impressions = (impressions ?? 0) + m.impressions;
      impressionsMeasured += 1;
    }
    if (m.clicks !== null) {
      clicks = (clicks ?? 0) + m.clicks;
      clicksMeasured += 1;
    }
  }
  return {
    postsCount: new Set(matches.map((m) => m.plannerPostId)).size,
    impressions,
    clicks,
    publications: matches.length,
    impressionsMeasuredPublications: impressionsMeasured,
    clicksMeasuredPublications: clicksMeasured,
    computedAt
  };
}

export type CampaignTrackerView = Omit<CampaignDashboardItem, 'postsCount' | 'impressions' | 'clicks'> & TrackerFigures;

/** A campaign tracker as of now: publications of its tag inside its dates, on any channel. */
export function presentCampaignTracker(
  item: CampaignDashboardItem,
  index: Map<string, TaggedPublication[]>,
  computedAt = new Date().toISOString()
): CampaignTrackerView {
  const matches = (index.get(normalizeTag(item.tag)) ?? []).filter(
    (m) => m.day >= item.startDate && m.day <= item.endDate
  );
  return { ...item, ...summarize(matches, computedAt) };
}

export type HashtagTrackerView = Omit<HashtagTrack, 'postsCount' | 'impressions'> &
  Omit<TrackerFigures, 'clicks' | 'clicksMeasuredPublications'>;

/** A hashtag tracker as of now: publications of its hashtag on its own network only. */
export function presentHashtagTracker(
  item: HashtagTrack,
  index: Map<string, TaggedPublication[]>,
  computedAt = new Date().toISOString()
): HashtagTrackerView {
  const matches = (index.get(normalizeTag(item.hashtag)) ?? []).filter((m) => m.network === item.network);
  const { clicks: _clicks, clicksMeasuredPublications: _measured, ...figures } = summarize(matches, computedAt);
  return { ...item, ...figures };
}
