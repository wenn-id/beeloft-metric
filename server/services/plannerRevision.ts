import { sha256Hex } from '../security/crypto.js';
import type { Brand, NetworkKey, NetworkPostOverride, PlannerPost } from '../types.js';

export interface PlannerRevisionInput {
  text: string;
  firstComment?: string;
  scheduledAt: string;
  networks: NetworkKey[];
  media?: Array<{
    id?: string;
    url: string;
    type: string;
    title?: string;
    thumbnailUrl?: string;
    coverOffsetMs?: number;
    customThumbnail?: boolean;
  }>;
  networkOverrides?: Partial<Record<NetworkKey, NetworkPostOverride>>;
  /** Connected provider account IDs per target network at approval/dispatch time. */
  destinationAccountIds?: Partial<Record<NetworkKey, string>>;
}

const VALID_PRIVACY = new Set([
  'PUBLIC_TO_EVERYONE',
  'MUTUAL_FOLLOW_FRIENDS',
  'FOLLOWER_OF_CREATOR',
  'SELF_ONLY',
  'public',
  'unlisted',
  'private'
]);

const VALID_IG_PLACEMENT = new Set(['FEED', 'REELS', 'STORY']);
const VALID_FB_PLACEMENT = new Set(['FEED', 'REELS', 'STORY']);
const VALID_POST_FORMAT = new Set([
  'FEED',
  'REELS',
  'STORY',
  'CAROUSEL',
  'SHORT',
  'VIDEO',
  'PIN',
  'DOCUMENT',
  'THREAD'
]);
const VALID_TIKTOK_MODE = new Set(['DIRECT_POST', 'DRAFT_INBOX']);
const VALID_PARSE_MODE = new Set(['HTML', 'MarkdownV2']);

function isSafeHttpLink(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function sanitizeNetworkOverrides(
  raw: unknown
): Partial<Record<NetworkKey, NetworkPostOverride>> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Partial<Record<NetworkKey, NetworkPostOverride>> = {};
  const entries = Object.entries(raw as Record<string, unknown>).slice(0, 20);

  for (const [k, v] of entries) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const src = v as Record<string, unknown>;
    const clean: NetworkPostOverride = {};

    if (typeof src.text === 'string' && src.text.trim()) {
      clean.text = src.text.trim().slice(0, 10_000);
    }
    if (typeof src.firstComment === 'string' && src.firstComment.trim()) {
      clean.firstComment = src.firstComment.trim().slice(0, 2_200);
    }
    if (typeof src.title === 'string' && src.title.trim()) {
      clean.title = src.title.trim().slice(0, 200);
    }
    if (typeof src.description === 'string' && src.description.trim()) {
      clean.description = src.description.trim().slice(0, 5_000);
    }
    if (typeof src.boardId === 'string' && src.boardId.trim()) {
      clean.boardId = src.boardId.trim().slice(0, 120);
    }
    if (typeof src.link === 'string' && src.link.trim() && isSafeHttpLink(src.link.trim())) {
      clean.link = src.link.trim().slice(0, 2_048);
    }
    if (typeof src.privacyLevel === 'string' && VALID_PRIVACY.has(src.privacyLevel)) {
      clean.privacyLevel = src.privacyLevel as NetworkPostOverride['privacyLevel'];
    }
    if (typeof src.mode === 'string' && VALID_TIKTOK_MODE.has(src.mode)) {
      clean.mode = src.mode as NetworkPostOverride['mode'];
    }
    if (typeof src.igPlacement === 'string' && VALID_IG_PLACEMENT.has(src.igPlacement)) {
      clean.igPlacement = src.igPlacement as NetworkPostOverride['igPlacement'];
    }
    if (typeof src.fbPlacement === 'string' && VALID_FB_PLACEMENT.has(src.fbPlacement)) {
      clean.fbPlacement = src.fbPlacement as NetworkPostOverride['fbPlacement'];
    }
    if (typeof src.postFormat === 'string' && VALID_POST_FORMAT.has(src.postFormat)) {
      clean.postFormat = src.postFormat as NetworkPostOverride['postFormat'];
    }
    if (Array.isArray(src.collaborators)) {
      const collabs = src.collaborators
        .map((c) => String(c ?? '').trim().replace(/^@+/, ''))
        .filter((c) => /^[a-zA-Z0-9._]{1,30}$/.test(c))
        .slice(0, 5);
      if (collabs.length > 0) clean.collaborators = Array.from(new Set(collabs));
    }
    if (typeof src.isShort === 'boolean' && src.isShort) {
      clean.isShort = true;
    }
    if (Array.isArray(src.threadParts)) {
      const parts = src.threadParts
        .map((p) => String(p ?? '').trim().slice(0, 500))
        .filter(Boolean)
        .slice(0, 11);
      if (parts.length > 0) clean.threadParts = parts;
    }
    if (typeof src.threadDelaySeconds === 'number' && Number.isFinite(src.threadDelaySeconds)) {
      const clamped = Math.max(0, Math.min(30, Math.round(src.threadDelaySeconds)));
      if (clamped > 0) clean.threadDelaySeconds = clamped;
    }
    if (typeof src.disableComment === 'boolean' && src.disableComment) clean.disableComment = true;
    if (typeof src.disableDuet === 'boolean' && src.disableDuet) clean.disableDuet = true;
    if (typeof src.disableStitch === 'boolean' && src.disableStitch) clean.disableStitch = true;
    if (typeof src.chatId === 'string' && src.chatId.trim()) {
      clean.chatId = src.chatId.trim().slice(0, 128);
    }
    if (typeof src.parseMode === 'string' && VALID_PARSE_MODE.has(src.parseMode)) {
      clean.parseMode = src.parseMode as NetworkPostOverride['parseMode'];
    }
    if (typeof src.username === 'string' && src.username.trim()) {
      clean.username = src.username.trim().slice(0, 80);
    }
    if (typeof src.embedTitle === 'string' && src.embedTitle.trim()) {
      clean.embedTitle = src.embedTitle.trim().slice(0, 256);
    }
    if (typeof src.embedColor === 'number' && Number.isFinite(src.embedColor)) {
      clean.embedColor = Math.max(0, Math.min(0xffffff, Math.floor(src.embedColor)));
    }

    if (Object.keys(clean).length > 0) {
      out[k as NetworkKey] = clean;
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function canonicalizeOverrides(
  overrides?: Partial<Record<NetworkKey, NetworkPostOverride>>
): Record<string, Record<string, unknown>> | undefined {
  const clean = sanitizeNetworkOverrides(overrides);
  if (!clean) return undefined;
  const sortedNets = Object.keys(clean).sort();
  if (sortedNets.length === 0) return undefined;
  const result: Record<string, Record<string, unknown>> = {};
  for (const net of sortedNets) {
    const val = clean[net as NetworkKey]!;
    const sortedObj: Record<string, unknown> = {};
    for (const field of Object.keys(val).sort()) {
      sortedObj[field] = (val as Record<string, unknown>)[field];
    }
    result[net] = sortedObj;
  }
  return result;
}

/**
 * Cover fields the publisher sends to providers (Instagram `cover_url` / `thumb_offset`, TikTok
 * `video_cover_timestamp_ms`, YouTube custom thumbnail). They are part of the approved revision so
 * changing them invalidates an approval. Emitted only when they would be sent, so posts without a
 * custom cover or cover offset keep their existing digest. An auto-generated `thumbnailUrl` without
 * `customThumbnail` is never sent to a provider and is not hashed.
 */
function outboundCoverFields(m: {
  thumbnailUrl?: string;
  coverOffsetMs?: number;
  customThumbnail?: boolean;
}): { coverUrl?: string; coverOffsetMs?: number } {
  // Truthiness, not `=== true`: the publisher sends the cover whenever `customThumbnail` is truthy, and
  // media from the API is not runtime-validated, so a non-boolean value must be hashed the same way.
  // Hash the raw string without trimming so whitespace-prefixed mutations invalidate prior approval.
  const coverUrl = m.customThumbnail && m.thumbnailUrl != null ? String(m.thumbnailUrl) : '';
  const offset =
    typeof m.coverOffsetMs === 'number' && Number.isFinite(m.coverOffsetMs) && m.coverOffsetMs >= 0
      ? Math.round(m.coverOffsetMs)
      : undefined;
  return {
    ...(coverUrl ? { coverUrl } : {}),
    ...(offset !== undefined ? { coverOffsetMs: offset } : {})
  };
}

export function resolvePostDestinationAccountIds(
  brand: Brand | undefined,
  networks: NetworkKey[] | undefined
): Partial<Record<NetworkKey, string>> | undefined {
  if (!brand?.connections || !Array.isArray(networks) || networks.length === 0) return undefined;
  const out: Partial<Record<NetworkKey, string>> = {};
  const uniqueSorted = Array.from(new Set(networks)).sort();
  for (const net of uniqueSorted) {
    const conn = brand.connections[net];
    const acct = typeof conn?.accountId === 'string' ? conn.accountId.trim() : '';
    if (conn?.connected && acct) {
      out[net] = acct;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function canonicalizeDestinationAccountIds(
  accounts?: Partial<Record<NetworkKey, string>>
): Record<string, string> | undefined {
  if (!accounts || typeof accounts !== 'object') return undefined;
  const sortedNets = Object.keys(accounts).sort();
  const out: Record<string, string> = {};
  for (const net of sortedNets) {
    const raw = accounts[net as NetworkKey];
    const val = typeof raw === 'string' ? raw.trim() : '';
    if (val) out[net] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Computes a deterministic SHA-256 revision digest covering all substantive
 * content, attachments, per-network overrides, destinations, connected account IDs, and scheduling details.
 * Preserves legacy hash digests whenever networkOverrides, destinationAccountIds, and custom cover fields are absent.
 */
export async function computePlannerPostRevision(post: PlannerRevisionInput): Promise<string> {
  const canonical: Record<string, unknown> = {
    text: String(post.text ?? '').trim(),
    firstComment: String(post.firstComment ?? '').trim(),
    scheduledAt: String(post.scheduledAt ?? '').trim(),
    networks: Array.isArray(post.networks)
      ? Array.from(new Set(post.networks.map((n) => String(n).trim()))).sort()
      : [],
    media: Array.isArray(post.media)
      ? post.media.map((m) => ({
          id: m.id ? String(m.id) : '',
          type: String(m.type ?? ''),
          url: String(m.url ?? '').trim(),
          ...(m.title ? { title: String(m.title).trim() } : {}),
          ...outboundCoverFields(m)
        }))
      : []
  };
  const overrides = canonicalizeOverrides(post.networkOverrides);
  if (overrides) {
    canonical.networkOverrides = overrides;
  }
  const destAccounts = canonicalizeDestinationAccountIds(post.destinationAccountIds);
  if (destAccounts) {
    canonical.destinationAccountIds = destAccounts;
  }
  return sha256Hex(JSON.stringify(canonical));
}

export async function computePlannerContentRevision(
  post: Pick<PlannerRevisionInput, 'text' | 'firstComment' | 'media' | 'networkOverrides'>
): Promise<string> {
  const canonical: Record<string, unknown> = {
    text: String(post.text ?? '').trim(),
    firstComment: String(post.firstComment ?? '').trim(),
    media: Array.isArray(post.media)
      ? post.media.map((m) => ({
          id: m.id ? String(m.id) : '',
          type: String(m.type ?? ''),
          url: String(m.url ?? '').trim(),
          ...(m.title ? { title: String(m.title).trim() } : {}),
          ...outboundCoverFields(m)
        }))
      : []
  };
  const overrides = canonicalizeOverrides(post.networkOverrides);
  if (overrides) {
    canonical.networkOverrides = overrides;
  }
  return sha256Hex(JSON.stringify(canonical));
}

export function hasOutboundCoverFields(
  media?: Array<{
    thumbnailUrl?: string;
    coverOffsetMs?: number;
    customThumbnail?: boolean;
  }>
): boolean {
  if (!Array.isArray(media) || media.length === 0) return false;
  return media.some((m) => Object.keys(outboundCoverFields(m)).length > 0);
}

/**
 * Legacy pre-cover content digest (without outboundCoverFields). Used ONLY to recognize
 * unchanged pre-upgrade delivery receipts on posts whose cover has not been edited since
 * outboundCoverFields was added to computePlannerContentRevision.
 */
export async function computeLegacyPlannerContentRevision(
  post: Pick<PlannerRevisionInput, 'text' | 'firstComment' | 'media' | 'networkOverrides'>
): Promise<string> {
  const canonical: Record<string, unknown> = {
    text: String(post.text ?? '').trim(),
    firstComment: String(post.firstComment ?? '').trim(),
    media: Array.isArray(post.media)
      ? post.media.map((m) => ({
          id: m.id ? String(m.id) : '',
          type: String(m.type ?? ''),
          url: String(m.url ?? '').trim(),
          ...(m.title ? { title: String(m.title).trim() } : {})
        }))
      : []
  };
  const overrides = canonicalizeOverrides(post.networkOverrides);
  if (overrides) {
    canonical.networkOverrides = overrides;
  }
  return sha256Hex(JSON.stringify(canonical));
}

export function postToRevisionInput(post: PlannerPost, brand?: Brand): PlannerRevisionInput {
  const destinationAccountIds = resolvePostDestinationAccountIds(brand, post.networks);
  return {
    text: post.text,
    firstComment: post.firstComment,
    scheduledAt: post.scheduledAt,
    networks: post.networks,
    media: post.media,
    ...(post.networkOverrides ? { networkOverrides: post.networkOverrides } : {}),
    ...(destinationAccountIds ? { destinationAccountIds } : {})
  };
}
