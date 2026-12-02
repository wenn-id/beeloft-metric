import { sha256Hex } from '../security/crypto.js';
import type { NetworkKey, PlannerPost } from '../types.js';

export interface PlannerRevisionInput {
  text: string;
  firstComment?: string;
  scheduledAt: string;
  networks: NetworkKey[];
  media?: Array<{ id?: string; url: string; type: string }>;
}

/**
 * Computes a deterministic SHA-256 revision digest covering all substantive
 * content, attachments, destinations, and scheduling details of a planner post.
 */
export async function computePlannerPostRevision(post: PlannerRevisionInput): Promise<string> {
  const canonical = {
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
          url: String(m.url ?? '').trim()
        }))
      : []
  };
  return sha256Hex(JSON.stringify(canonical));
}

export async function computePlannerContentRevision(
  post: Pick<PlannerRevisionInput, 'text' | 'firstComment' | 'media'>
): Promise<string> {
  const canonical = {
    text: String(post.text ?? '').trim(),
    firstComment: String(post.firstComment ?? '').trim(),
    media: Array.isArray(post.media)
      ? post.media.map((m) => ({
          id: m.id ? String(m.id) : '',
          type: String(m.type ?? ''),
          url: String(m.url ?? '').trim()
        }))
      : []
  };
  return sha256Hex(JSON.stringify(canonical));
}

export function postToRevisionInput(post: PlannerPost): PlannerRevisionInput {
  return {
    text: post.text,
    firstComment: post.firstComment,
    scheduledAt: post.scheduledAt,
    networks: post.networks,
    media: post.media
  };
}
