import { fetchWithTimeout } from '../security/authGuard.js';
import {
  ensureFreshOAuthCredential,
  metaGraphUrl,
  resolveInstagramGraphContext
} from './socialTransport.js';
import type {
  AutomationFlow,
  EdgeEnv,
  FlowDelayPreset,
  FlowTriggerType,
  NetworkKey,
  PlatformRepository
} from '../types.js';

export const DEFAULT_FOLLOW_PROMPT_TEXT =
  'Thanks for reaching out! Please follow our account first, then reply DONE to receive your link.';

export const FLOW_DELAY_RANGES: Record<
  FlowDelayPreset,
  { label: string; minSec: number; maxSec: number }
> = {
  instant: { label: 'Instant (0s)', minSec: 0, maxSec: 0 },
  casual: { label: 'Casual (15-45s)', minSec: 15, maxSec: 45 },
  human: { label: 'Natural human (1-3m)', minSec: 60, maxSec: 180 },
  relaxed: { label: 'Relaxed batch (5-10m)', minSec: 300, maxSec: 600 }
};

export function normalizeFlowTriggerType(raw: unknown): FlowTriggerType {
  if (
    raw === 'comment' ||
    raw === 'dm_keyword' ||
    raw === 'story_reply' ||
    raw === 'story_mention' ||
    raw === 'spam_guard'
  ) {
    return raw;
  }
  return 'comment';
}

export function normalizeFlowDelayPreset(raw: unknown): FlowDelayPreset {
  if (raw === 'instant' || raw === 'casual' || raw === 'human' || raw === 'relaxed') {
    return raw;
  }
  return 'instant';
}

/**
 * Deterministic jitter within the chosen natural delay window when a seed string is given,
 * keeping retries reproducible and avoiding robotic burst patterns.
 */
export function computeFlowDelaySeconds(
  preset: FlowDelayPreset | undefined,
  seed?: string
): number {
  const key = normalizeFlowDelayPreset(preset);
  const range = FLOW_DELAY_RANGES[key];
  if (range.maxSec <= range.minSec) return range.minSec;
  const span = range.maxSec - range.minSec + 1;
  if (seed) {
    let h = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return range.minSec + (Math.abs(h) % span);
  }
  return range.minSec + Math.floor(Math.random() * span);
}

export interface InboundFlowMatchInput {
  flows: AutomationFlow[];
  blogId: number;
  network: NetworkKey;
  eventKind: 'comment' | 'dm_keyword' | 'story_reply' | 'story_mention';
  text: string;
  isFollower?: boolean | null;
  seed?: string;
}

export interface MatchedAutomationFlow {
  id: string;
  name: string;
  triggerType: FlowTriggerType;
  dmPayload: string;
  delaySeconds: number;
  gatedByFollow: boolean;
  autoLikeComment: boolean;
  publicReplyText: string | null;
}

export interface MatchedSpamFlow {
  id: string;
  name: string;
  matchedKeyword: string;
}

const FOLLOW_UNLOCK_WORDS = new Set(['done', 'followed', 'sudah', 'udah', 'ok', 'ready']);

function matchesAnyKeyword(haystack: string, keywords: string[] | undefined): string | null {
  if (!Array.isArray(keywords) || keywords.length === 0) return null;
  const upper = haystack.toUpperCase();
  for (const raw of keywords) {
    const kw = String(raw || '').trim();
    if (!kw) continue;
    if (upper.includes(kw.toUpperCase())) return kw;
  }
  return null;
}

export function evaluateInboundFlows(input: InboundFlowMatchInput): {
  spamMatches: MatchedSpamFlow[];
  dmMatches: MatchedAutomationFlow[];
} {
  const active = input.flows.filter(
    (f) => f.blogId === input.blogId && f.network === input.network && f.status === 'ACTIVE'
  );

  // 1. Check spam keyword auto-hide rules first on comments (suppresses DM replies on spam!)
  const spamMatches: MatchedSpamFlow[] = [];
  if (input.eventKind === 'comment') {
    for (const f of active) {
      const tType = normalizeFlowTriggerType(f.triggerType);
      const wantsHide = Boolean(f.autoHideSpam) || tType === 'spam_guard';
      if (!wantsHide) continue;
      const list = f.spamKeywords?.length
        ? f.spamKeywords
        : tType === 'spam_guard'
          ? f.keywords
          : [];
      const hit = matchesAnyKeyword(input.text, list);
      if (hit) {
        spamMatches.push({ id: f.id, name: f.name, matchedKeyword: hit });
      }
    }
  }
  if (spamMatches.length > 0) {
    return { spamMatches, dmMatches: [] };
  }

  // 2. Match DM / Comment / Story reply / Story mention triggers
  const dmMatches: MatchedAutomationFlow[] = [];
  const normToken = input.text.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const isUnlockAck = FOLLOW_UNLOCK_WORDS.has(normToken);

  for (const f of active) {
    const tType = normalizeFlowTriggerType(f.triggerType);
    if (tType === 'spam_guard') continue;
    if (tType !== input.eventKind) continue;

    const triggerOk =
      f.commentTrigger === 'all' ||
      Boolean(matchesAnyKeyword(input.text, f.keywords)) ||
      (Boolean(f.requireFollow) && input.eventKind === 'dm_keyword' && isUnlockAck);
    if (!triggerOk) continue;

    // Mandatory-follow gate: release full dmText + buttonUrl only when follower verified true
    const requireFollow = Boolean(f.requireFollow);
    const followerVerified = input.isFollower === true;
    const gatedByFollow = requireFollow && !followerVerified;
    const dmPayload = gatedByFollow
      ? (f.followPromptText?.trim() || DEFAULT_FOLLOW_PROMPT_TEXT)
      : `${f.dmText} ${f.buttonUrl}`.trim();

    const delaySeconds = computeFlowDelaySeconds(
      f.delayPreset,
      input.seed ? `${input.seed}:${f.id}` : undefined
    );

    const replies = Array.isArray(f.publicReplies)
      ? f.publicReplies.map((r) => String(r || '').trim()).filter(Boolean)
      : [];
    const pickIdx = replies.length > 0 ? Math.abs((f.executionsCount || 0) % replies.length) : 0;
    const publicReplyText =
      input.eventKind === 'comment' && Boolean(f.sendPublicReply) && replies.length > 0
        ? replies[pickIdx]
        : null;

    dmMatches.push({
      id: f.id,
      name: f.name,
      triggerType: tType,
      dmPayload,
      delaySeconds,
      gatedByFollow,
      autoLikeComment: input.eventKind === 'comment' && Boolean(f.autoLikeComment),
      publicReplyText
    });
  }

  return { spamMatches, dmMatches };
}

export async function hideProviderComment(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  blogId: number;
  network: NetworkKey;
  commentId: string;
}): Promise<{ ok: boolean; detail: string }> {
  const stored = await params.repo.getOAuthCredential(params.blogId, params.network);
  if (!stored?.accessToken || stored.accessToken.startsWith('public:') || stored.accessToken.startsWith('apikey:')) {
    return { ok: false, detail: `Missing write OAuth credential for ${params.network} comment hide` };
  }
  const cred = await ensureFreshOAuthCredential({ repo: params.repo, env: params.env, cred: stored });

  try {
    if (params.network === 'instagram') {
      const { rawToken, graphBase } = resolveInstagramGraphContext(cred, params.env);
      const res = await fetchWithTimeout(`${graphBase}/${encodeURIComponent(params.commentId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hide: true, access_token: rawToken })
      });
      return res.ok
        ? { ok: true, detail: 'Comment hidden via Instagram Graph API' }
        : { ok: false, detail: `Instagram hide HTTP ${res.status}` };
    }
    if (params.network === 'facebook') {
      const res = await fetchWithTimeout(
        metaGraphUrl(encodeURIComponent(params.commentId), params.env),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ is_hidden: true, access_token: cred.accessToken })
        }
      );
      return res.ok
        ? { ok: true, detail: 'Comment hidden via Facebook Graph API' }
        : { ok: false, detail: `Facebook hide HTTP ${res.status}` };
    }
    return { ok: false, detail: `Auto-hide comment is not exposed by ${params.network} API` };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : 'hide request failed' };
  }
}

export async function likeProviderComment(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  blogId: number;
  network: NetworkKey;
  commentId: string;
}): Promise<{ ok: boolean; unsupported?: boolean; detail: string }> {
  if (params.network === 'tiktok') {
    return {
      ok: false,
      unsupported: true,
      detail: 'TikTok public API v2 does not expose third-party comment-like mutations'
    };
  }
  if (params.network !== 'facebook') {
    return {
      ok: false,
      unsupported: true,
      detail: `Auto-like comment is only exposed on Facebook Graph API (${params.network} unsupported)`
    };
  }
  const stored = await params.repo.getOAuthCredential(params.blogId, 'facebook');
  if (!stored?.accessToken || stored.accessToken.startsWith('public:') || stored.accessToken.startsWith('apikey:')) {
    return { ok: false, detail: 'Missing connected write Facebook OAuth credential for auto-like' };
  }
  const cred = await ensureFreshOAuthCredential({ repo: params.repo, env: params.env, cred: stored });
  try {
    const res = await fetchWithTimeout(
      metaGraphUrl(`${encodeURIComponent(params.commentId)}/likes`, params.env),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: cred.accessToken })
      }
    );
    return res.ok
      ? { ok: true, detail: 'Comment liked via Facebook Graph API' }
      : { ok: false, detail: `Facebook like HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : 'like request failed' };
  }
}

export const PHASE3_FLOW_TEMPLATES = [
  {
    id: 'tpl-ig-comment-dm',
    name: 'IG Comment-to-DM + Follow Gate',
    description: 'Reply to keyword comments, verify follower status first, then deliver your link with natural human delay.',
    network: 'instagram' as const,
    triggerType: 'comment' as const,
    commentTrigger: 'withKeywords' as const,
    keywords: ['GUIDE', 'LINK', 'MAU', 'INFO'],
    publicReplies: ['Sent to your DM!', 'Check your inbox now!'],
    dmText: 'Here is the resource you requested:',
    buttonText: 'Open guide',
    requireFollow: true,
    delayPreset: 'casual' as const
  },
  {
    id: 'tpl-ig-story-reply',
    name: 'IG Story Reply & Mention Auto-DM',
    description: 'Auto-respond when someone replies to your Story with a promo keyword.',
    network: 'instagram' as const,
    triggerType: 'story_reply' as const,
    commentTrigger: 'withKeywords' as const,
    keywords: ['PROMO', 'DISKON', 'PRICE', 'HARGA'],
    publicReplies: [],
    dmText: 'Thanks for replying to our Story! Grab the promo details here:',
    buttonText: 'See promo',
    delayPreset: 'casual' as const
  },
  {
    id: 'tpl-messenger-keyword',
    name: 'FB Messenger Keyword Auto-Reply',
    description: 'Instantly answer incoming Messenger DMs matching catalog or booking keywords.',
    network: 'facebook' as const,
    triggerType: 'dm_keyword' as const,
    commentTrigger: 'withKeywords' as const,
    keywords: ['CATALOG', 'KATALOG', 'BOOK', 'ORDER'],
    publicReplies: [],
    dmText: 'Thanks for messaging us! Browse our latest catalog here:',
    buttonText: 'View catalog',
    delayPreset: 'instant' as const
  },
  {
    id: 'tpl-spam-auto-hide',
    name: 'Spam Keyword Auto-Hide Guard',
    description: 'Automatically hide spam/gambling/scam comments on Instagram or Facebook before followers see them.',
    network: 'instagram' as const,
    triggerType: 'spam_guard' as const,
    commentTrigger: 'withKeywords' as const,
    keywords: ['JUDOL', 'SLOT', 'GACOR', 'CRYPTO SIGNAL', 'WHATSAPP HACK'],
    publicReplies: [],
    dmText: 'Spam guard (auto-hide only, no DM sent)',
    buttonText: 'None',
    autoHideSpam: true,
    spamKeywords: ['JUDOL', 'SLOT', 'GACOR', 'CRYPTO SIGNAL', 'WHATSAPP HACK'],
    delayPreset: 'instant' as const
  }
];
