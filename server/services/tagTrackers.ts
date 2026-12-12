import { mergePostInventoryRows, providerDeliveryKey, providerPostIdOf } from './postInventory.js';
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
    const key = providerDeliveryKey(row.network, providerPostIdOf(row), row.accountId, row.telegramChatId);
    if (key) rowByProviderId.set(`${row.network}|${key}`, row);
    if (!row.plannerPostId && row.id.startsWith('tp-')) legacyRows.push(row);
  }
  const index = new Map<string, TaggedPublication[]>();
  const seenByTag = new Map<string, Set<string>>();
  const history: Array<{ tokens: Set<string>; entry: TaggedPublication; key: string }> = [];
  const add = (tokens: Set<string>, entry: TaggedPublication, key: string) => {
    for (const token of tokens) {
      const seen = seenByTag.get(token);
      if (seen?.has(key)) continue;
      if (seen) seen.add(key);
      else seenByTag.set(token, new Set([key]));
      const list = index.get(token);
      if (list) list.push(entry);
      else index.set(token, [entry]);
    }
  };
  for (const post of [...(workspace.plannerPosts ?? []), ...(workspace.deletedPosts ?? [])]) {
    if (post.blogId !== blogId) continue;
    const tokens = extractHashtagTokens(`${post.text ?? ''}\n${post.firstComment ?? ''}`);
    if (tokens.size === 0) continue;
    const track = (
      network: NetworkKey, at: string, isHistory: boolean,
      providerPostId?: string, accountId?: string, chatId?: string
    ) => {
      const day = brandDayOfTimestamp(at, brand.timezone);
      if (!day) return;
      const providerKey = providerDeliveryKey(network, providerPostId, accountId, chatId);
      const destination = chatId?.trim() || accountId?.trim();
      if (isHistory && !providerKey && !destination) return;
      const key = providerKey
        ? `${network}|${providerKey}`
        : `${post.id}|${network}${isHistory ? `|acct:${destination}` : ''}`;
      const providerRow = providerKey ? rowByProviderId.get(`${network}|${providerKey}`) : undefined;
      const plannerRow = rowByPlanner.get(`${network}|${post.id}`) ??
        legacyRows.find((r) => r.network === network && r.id.startsWith(`tp-${post.id}-`) && r.id.endsWith(`-${network}`));
      const plannerRowChat = plannerRow?.telegramChatId?.trim() || plannerRow?.accountId?.trim();
      const plannerRowProviderId = plannerRow ? providerPostIdOf(plannerRow) : undefined;
      const telegramMatch = (!destination || plannerRowChat === destination) &&
        (!providerPostId || !plannerRowProviderId || plannerRowProviderId === providerPostId);
      // The planner-ID fallback row may have been written for a different provider account (the
      // brand was reconnected) or a different provider post. Attaching it would count that
      // delivery's impressions and clicks a second time, so on every network a known account or
      // provider post ID that differs leaves this publication counted but unmeasured.
      const plannerRowAccount = plannerRow?.accountId?.trim();
      const receiptAccount = accountId?.trim();
      const accountMatch =
        (!receiptAccount || !plannerRowAccount || plannerRowAccount === receiptAccount) &&
        (!providerPostId || !plannerRowProviderId || plannerRowProviderId === providerPostId);
      const row = providerRow ??
        (!isHistory && (network === 'telegram' ? telegramMatch : accountMatch) ? plannerRow : undefined);
      const entry: TaggedPublication = {
        plannerPostId: post.id,
        network,
        day,
        impressions: typeof row?.impressions === 'number' ? row.impressions : null,
        clicks: typeof row?.clicks === 'number' ? row.clicks : null
      };
      if (isHistory) history.push({ tokens, entry, key });
      else add(tokens, entry, key);
    };

    const receipts = Array.isArray(post.deliveryResults) ? post.deliveryResults : [];
    for (const r of receipts) {
      const chatId = r.telegramChatId || (r.network === 'telegram' ? post.networkOverrides?.telegram?.chatId : undefined);
      if (r.status === 'PUBLISHED') track(r.network, r.attemptedAt, false, r.providerPostId, r.accountId, chatId);
      for (const h of r.supersededAccountReceipts ?? []) {
        if (h.status === 'PUBLISHED') track(h.network, h.attemptedAt, true, h.providerPostId, h.accountId, h.telegramChatId);
      }
    }
    if (receipts.length === 0 && post.status === 'PUBLISHED') {
      for (const network of post.networks) track(network, post.scheduledAt, false);
    }
  }
  // Prefer the current record for each tag, while keeping tags unique to a historical copy.
  for (const item of history) add(item.tokens, item.entry, item.key);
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
