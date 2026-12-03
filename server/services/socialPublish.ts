import { buildUnmeasuredPostRow } from './postMetrics.js';
import { fetchWithTimeout } from '../security/authGuard.js';
import { hmacSha256Hex, randomToken, sha256Hex, timingSafeEqualStr } from '../security/crypto.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { isFeatureEnabledForAccount } from './featureFlags.js';
import { computePlannerContentRevision } from './plannerRevision.js';
import {
  ensureFreshOAuthCredential,
  metaGraphUrl,
  resolveInstagramGraphContext
} from './socialTransport.js';
import type {
  BeeloftDatabase,
  EdgeEnv,
  NetworkKey,
  OAuthCredentialRow,
  PendingFlowDeliveryRow,
  PlannerPost,
  PlatformRepository,
  PostDeliveryResult
} from '../types.js';

export interface NetworkPublishCapability {
  supportsImage: boolean;
  maxImages?: number;
  supportsVideo: boolean;
  requiresMedia: boolean;
  supportsFirstComment: boolean;
  maxTextLength?: number;
}

export const NETWORK_PUBLISH_CAPABILITIES: Partial<Record<NetworkKey, NetworkPublishCapability>> = {
  twitter: {
    supportsImage: false,
    supportsVideo: false,
    requiresMedia: false,
    supportsFirstComment: false
  },
  bluesky: {
    supportsImage: false,
    supportsVideo: false,
    requiresMedia: false,
    supportsFirstComment: false,
    maxTextLength: 300
  },
  threads: {
    supportsImage: false,
    supportsVideo: false,
    requiresMedia: false,
    supportsFirstComment: false
  },
  facebook: {
    supportsImage: false,
    supportsVideo: false,
    requiresMedia: false,
    supportsFirstComment: false
  },
  instagram: {
    supportsImage: true,
    maxImages: 10,
    supportsVideo: false,
    requiresMedia: true,
    supportsFirstComment: false
  },
  linkedin: {
    supportsImage: false,
    supportsVideo: false,
    requiresMedia: false,
    supportsFirstComment: false
  }
};

export function mergeDeliveryResults(
  existing: PostDeliveryResult[] | undefined,
  incoming: PostDeliveryResult[]
): PostDeliveryResult[] {
  const merged = new Map<NetworkKey, PostDeliveryResult>();
  for (const prev of existing ?? []) {
    merged.set(prev.network, { ...prev });
  }
  for (const next of incoming) {
    const prior = merged.get(next.network);
    // Never overwrite a previously confirmed PUBLISHED receipt with a failure or missing entry
    if (prior?.status === 'PUBLISHED' && next.status !== 'PUBLISHED') {
      continue;
    }
    merged.set(next.network, { ...next });
  }
  return Array.from(merged.values());
}

export function validatePostDestinationCapabilities(
  post: Pick<PlannerPost, 'text' | 'firstComment' | 'media'>,
  net: NetworkKey
):
  | { ok: true; acceptedParts: string[]; acceptedAttachmentIds: string[] }
  | { ok: false; status: 'UNSUPPORTED' | 'FAILED'; detail: string; unsupportedParts: string[] } {
  const cap = NETWORK_PUBLISH_CAPABILITIES[net];
  if (!cap) {
    return {
      ok: false,
      status: 'UNSUPPORTED',
      detail: 'Direct publishing API is not supported for this network',
      unsupportedParts: ['network']
    };
  }

  const unsupportedParts: string[] = [];
  const imageItems = post.media.filter((m) => m.type === 'IMAGE');
  const hasImage = imageItems.length > 0;
  const hasVideo = post.media.some((m) => m.type === 'VIDEO');
  const hasFirstComment = Boolean(post.firstComment?.trim());

  if (hasImage && !cap.supportsImage) unsupportedParts.push('image');
  if (hasImage && cap.supportsImage && cap.maxImages && imageItems.length > cap.maxImages) {
    unsupportedParts.push('image_count');
  }
  if (hasVideo && !cap.supportsVideo) unsupportedParts.push('video');
  if (hasFirstComment && !cap.supportsFirstComment) unsupportedParts.push('firstComment');

  if (unsupportedParts.length > 0) {
    const detail = unsupportedParts.includes('image_count')
      ? `Destination ${net} supports at most ${cap.maxImages} images per post (${imageItems.length} attached)`
      : `Destination ${net} does not support: ${unsupportedParts.join(', ')}`;
    return {
      ok: false,
      status: 'UNSUPPORTED',
      detail,
      unsupportedParts
    };
  }

  if (cap.maxTextLength && post.text.length > cap.maxTextLength) {
    return {
      ok: false,
      status: 'FAILED',
      detail: `Post text exceeds ${cap.maxTextLength} character limit for ${net}`,
      unsupportedParts: []
    };
  }

  const acceptedParts: string[] = ['text'];
  const acceptedAttachmentIds: string[] = [];
  if (hasImage && cap.supportsImage) {
    acceptedParts.push('image');
    if (imageItems.length > 1) acceptedParts.push('carousel');
    for (let idx = 0; idx < imageItems.length; idx += 1) {
      acceptedAttachmentIds.push(imageItems[idx].id || imageItems[idx].url || `image-${idx}`);
    }
  }
  if (hasVideo && cap.supportsVideo) acceptedParts.push('video');
  if (hasFirstComment && cap.supportsFirstComment) acceptedParts.push('firstComment');
  return { ok: true, acceptedParts, acceptedAttachmentIds };
}

export async function publishPostToConnectedNetworks(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  workspace: BeeloftDatabase;
  post: PlannerPost;
  onDestinationResult?: (partialResults: PostDeliveryResult[]) => Promise<void>;
}): Promise<{ allSucceeded: boolean; summaryNote: string; deliveryResults: PostDeliveryResult[] }> {
  const results: string[] = [];
  let anyFailure = params.post.networks.length === 0;
  const nowIso = new Date().toISOString();
  const currentContentRevision = await computePlannerContentRevision({
    text: params.post.text,
    firstComment: params.post.firstComment,
    media: params.post.media
  });

  // Seed durable receipt map ONLY with prior receipts that match this exact outbound content revision
  // so editing a partially published post can NEVER inherit a PUBLISHED receipt for copy never sent.
  const receiptMap = new Map<NetworkKey, PostDeliveryResult>();
  const priorPublished = new Map<NetworkKey, PostDeliveryResult>();
  for (const prev of params.post.deliveryResults ?? []) {
    const sameContent =
      !prev.contentRevision || prev.contentRevision === currentContentRevision;
    if (!sameContent) continue;
    receiptMap.set(prev.network, { ...prev, contentRevision: prev.contentRevision ?? currentContentRevision });
    if (prev.status === 'PUBLISHED') {
      priorPublished.set(prev.network, {
        ...prev,
        contentRevision: prev.contentRevision ?? currentContentRevision
      });
    }
  }

  const recordReceipt = (item: PostDeliveryResult) => {
    const stamped: PostDeliveryResult = {
      ...item,
      contentRevision: item.contentRevision ?? currentContentRevision
    };
    const existing = receiptMap.get(stamped.network);
    if (
      existing?.status === 'PUBLISHED' &&
      existing.contentRevision === stamped.contentRevision &&
      stamped.status !== 'PUBLISHED'
    ) {
      return;
    }
    receiptMap.set(stamped.network, stamped);
  };

  const snapshotReceipts = (): PostDeliveryResult[] => {
    const ordered: PostDeliveryResult[] = [];
    const seen = new Set<NetworkKey>();
    for (const net of params.post.networks) {
      const hit = receiptMap.get(net);
      if (hit) {
        ordered.push({ ...hit });
        seen.add(net);
      }
    }
    for (const [net, hit] of receiptMap.entries()) {
      if (!seen.has(net)) ordered.push({ ...hit });
    }
    return ordered;
  };

  const emitProgress = async () => {
    if (params.onDestinationResult) {
      await params.onDestinationResult(snapshotReceipts());
    }
  };

  for (let netIdx = 0; netIdx < params.post.networks.length; netIdx += 1) {
    const net = params.post.networks[netIdx];
    const existingReceipt = priorPublished.get(net);
    if (existingReceipt) {
      recordReceipt(existingReceipt);
      results.push(`${net}: already published (skipped duplicate)`);
      continue;
    }

    const capCheck = validatePostDestinationCapabilities(params.post, net);
    if (!capCheck.ok) {
      anyFailure = true;
      recordReceipt({
        network: net,
        status: capCheck.status,
        detail: capCheck.detail,
        attemptedAt: nowIso,
        acceptedParts: [],
        unsupportedParts: capCheck.unsupportedParts.length > 0 ? capCheck.unsupportedParts : undefined
      });
      results.push(`${net}: ${capCheck.status.toLowerCase()} (${capCheck.detail})`);
      continue;
    }

    const storedCred: OAuthCredentialRow | null = await params.repo.getOAuthCredential(params.post.blogId, net);
    if (
      !storedCred?.accessToken ||
      storedCred.accessToken.startsWith('public:') ||
      storedCred.accessToken.startsWith('apikey:')
    ) {
      anyFailure = true;
      const detail = 'Missing connected write OAuth credential';
      recordReceipt({
        network: net,
        status: 'FAILED',
        detail,
        attemptedAt: nowIso,
        acceptedParts: []
      });
      results.push(`${net}: failed (${detail})`);
      continue;
    }

    const cred = await ensureFreshOAuthCredential({
      repo: params.repo,
      env: params.env,
      cred: storedCred
    });

    const attemptIso = new Date().toISOString();
    try {
      if (net === 'twitter') {
        const res = await fetchWithTimeout('https://api.twitter.com/2/tweets', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cred.accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ text: params.post.text })
        });
        const body = (await res.json().catch(() => ({}))) as { data?: { id?: string } };
        if (!res.ok) {
          anyFailure = true;
          const detail = `HTTP ${res.status}`;
          recordReceipt({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`twitter: ${detail}`);
        } else {
          recordReceipt({
            network: net,
            status: 'PUBLISHED',
            detail: 'Posted live',
            attemptedAt: attemptIso,
            providerPostId: body.data?.id,
            acceptedParts: capCheck.acceptedParts
          });
          results.push('twitter: posted live');
        }
      } else if (net === 'bluesky') {
        if (!cred.accountId) {
          anyFailure = true;
          const detail = 'Connected Bluesky credential is missing account DID';
          recordReceipt({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`bluesky: ${detail}`);
        } else {
          const res = await fetchWithTimeout('https://bsky.social/xrpc/com.atproto.repo.createRecord', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cred.accessToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              repo: cred.accountId,
              collection: 'app.bsky.feed.post',
              record: {
                $type: 'app.bsky.feed.post',
                text: params.post.text,
                createdAt: attemptIso
              }
            })
          });
          const body = (await res.json().catch(() => ({}))) as { uri?: string; cid?: string };
          if (!res.ok) {
            anyFailure = true;
            const detail = `HTTP ${res.status}`;
            recordReceipt({
              network: net,
              status: 'FAILED',
              detail,
              attemptedAt: attemptIso,
              acceptedParts: []
            });
            results.push(`bluesky: ${detail}`);
          } else {
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail: 'Posted live',
              attemptedAt: attemptIso,
              providerPostId: body.uri || body.cid,
              acceptedParts: capCheck.acceptedParts
            });
            results.push('bluesky: posted live');
          }
        }
      } else if (net === 'threads') {
        const cRes = await fetchWithTimeout(
          `https://graph.threads.net/v1.0/me/threads?media_type=TEXT&text=${encodeURIComponent(params.post.text)}&access_token=${encodeURIComponent(cred.accessToken)}`,
          { method: 'POST' }
        );
        const cj = (await cRes.json().catch(() => ({}))) as { id?: string };
        if (!cRes.ok || !cj.id) {
          anyFailure = true;
          const detail = `container HTTP ${cRes.status}`;
          recordReceipt({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`threads: ${detail}`);
        } else {
          const pRes = await fetchWithTimeout(
            `https://graph.threads.net/v1.0/me/threads_publish?creation_id=${encodeURIComponent(cj.id)}&access_token=${encodeURIComponent(cred.accessToken)}`,
            { method: 'POST' }
          );
          const pj = (await pRes.json().catch(() => ({}))) as { id?: string };
          if (!pRes.ok) {
            anyFailure = true;
            const detail = `publish HTTP ${pRes.status}`;
            recordReceipt({
              network: net,
              status: 'FAILED',
              detail,
              attemptedAt: attemptIso,
              acceptedParts: []
            });
            results.push(`threads: ${detail}`);
          } else {
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail: 'Posted live',
              attemptedAt: attemptIso,
              providerPostId: pj.id || cj.id,
              acceptedParts: capCheck.acceptedParts
            });
            results.push('threads: posted live');
          }
        }
      } else if (net === 'facebook') {
        if (!cred.accountId) {
          anyFailure = true;
          const detail = 'Connected Facebook credential is missing Page ID';
          recordReceipt({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`facebook: ${detail}`);
        } else {
          const res = await fetchWithTimeout(
            metaGraphUrl(`${encodeURIComponent(cred.accountId)}/feed`, params.env),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                message: params.post.text,
                access_token: cred.accessToken
              })
            }
          );
          const body = (await res.json().catch(() => ({}))) as { id?: string; post_id?: string };
          if (!res.ok) {
            anyFailure = true;
            const detail = `HTTP ${res.status}`;
            recordReceipt({
              network: net,
              status: 'FAILED',
              detail,
              attemptedAt: attemptIso,
              acceptedParts: []
            });
            results.push(`facebook: ${detail}`);
          } else {
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail: 'Posted live',
              attemptedAt: attemptIso,
              providerPostId: body.id || body.post_id,
              acceptedParts: capCheck.acceptedParts
            });
            results.push('facebook: posted live');
          }
        }
      } else if (net === 'instagram') {
        const imageItems = params.post.media.filter((m) => m.type === 'IMAGE' && Boolean(m.url));
        if (!cred.accessToken.startsWith('igdirect:') && !cred.accountId) {
          anyFailure = true;
          const detail = 'Connected Instagram credential is missing Business Account ID';
          recordReceipt({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`instagram: ${detail}`);
        } else if (imageItems.length === 0) {
          anyFailure = true;
          const detail = 'media attachment required by Instagram Graph API';
          recordReceipt({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`instagram: ${detail}`);
        } else {
          const { rawToken, graphBase, targetNode } = resolveInstagramGraphContext(cred, params.env);
          let creationId: string | null = null;
          let igError: string | null = null;

          if (imageItems.length === 1) {
            const containerRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                image_url: imageItems[0].url,
                caption: params.post.text,
                access_token: rawToken
              })
            });
            const containerJson = (await containerRes.json().catch(() => ({}))) as { id?: string };
            if (!containerRes.ok || !containerJson.id) {
              igError = `container error HTTP ${containerRes.status}`;
            } else {
              creationId = containerJson.id;
            }
          } else {
            // Real Instagram Carousel flow (2-10 images): create child containers -> CAROUSEL parent -> media_publish
            const childIds: string[] = [];
            for (let idx = 0; idx < imageItems.length; idx += 1) {
              const childRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  image_url: imageItems[idx].url,
                  is_carousel_item: true,
                  access_token: rawToken
                })
              });
              const childJson = (await childRes.json().catch(() => ({}))) as { id?: string };
              if (!childRes.ok || !childJson.id) {
                igError = `carousel item ${idx + 1} container error HTTP ${childRes.status}`;
                break;
              }
              childIds.push(childJson.id);
            }

            if (!igError) {
              const parentRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  media_type: 'CAROUSEL',
                  children: childIds.join(','),
                  caption: params.post.text,
                  access_token: rawToken
                })
              });
              const parentJson = (await parentRes.json().catch(() => ({}))) as { id?: string };
              if (!parentRes.ok || !parentJson.id) {
                igError = `carousel container error HTTP ${parentRes.status}`;
              } else {
                creationId = parentJson.id;
              }
            }
          }

          if (igError || !creationId) {
            anyFailure = true;
            const detail = igError || 'Instagram container creation failed';
            recordReceipt({
              network: net,
              status: 'FAILED',
              detail,
              attemptedAt: attemptIso,
              acceptedParts: []
            });
            results.push(`instagram: ${detail}`);
          } else {
            const pubRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media_publish`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                creation_id: creationId,
                access_token: rawToken
              })
            });
            const pubJson = (await pubRes.json().catch(() => ({}))) as { id?: string };
            if (!pubRes.ok) {
              anyFailure = true;
              const detail = `publish HTTP ${pubRes.status}`;
              recordReceipt({
                network: net,
                status: 'FAILED',
                detail,
                attemptedAt: attemptIso,
                acceptedParts: []
              });
              results.push(`instagram: ${detail}`);
            } else {
              recordReceipt({
                network: net,
                status: 'PUBLISHED',
                detail: imageItems.length > 1 ? `Posted live (${imageItems.length}-image carousel)` : 'Posted live',
                attemptedAt: attemptIso,
                providerPostId: pubJson.id || creationId,
                acceptedParts: capCheck.acceptedParts,
                acceptedAttachmentIds: capCheck.acceptedAttachmentIds
              });
              results.push(
                imageItems.length > 1 ? `instagram: posted ${imageItems.length}-image carousel` : 'instagram: posted live'
              );
            }
          }
        }
      } else if (net === 'linkedin') {
        if (!cred.accountId) {
          anyFailure = true;
          const detail = 'Connected LinkedIn credential is missing member URN ID';
          recordReceipt({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`linkedin: ${detail}`);
        } else {
          const res = await fetchWithTimeout('https://api.linkedin.com/v2/ugcPosts', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cred.accessToken}`,
              'Content-Type': 'application/json',
              'X-Restli-Protocol-Version': '2.0.0'
            },
            body: JSON.stringify({
              author: `urn:li:person:${cred.accountId}`,
              lifecycleState: 'PUBLISHED',
              specificContent: {
                'com.linkedin.ugc.ShareContent': {
                  shareCommentary: { text: params.post.text },
                  shareMediaCategory: 'NONE'
                }
              },
              visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' }
            })
          });
          const body = (await res.json().catch(() => ({}))) as { id?: string };
          if (!res.ok) {
            anyFailure = true;
            const detail = `HTTP ${res.status}`;
            recordReceipt({
              network: net,
              status: 'FAILED',
              detail,
              attemptedAt: attemptIso,
              acceptedParts: []
            });
            results.push(`linkedin: ${detail}`);
          } else {
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail: 'Posted live',
              attemptedAt: attemptIso,
              providerPostId: res.headers.get('x-restli-id') || body.id,
              acceptedParts: capCheck.acceptedParts
            });
            results.push('linkedin: posted live');
          }
        }
      }
    } catch (err) {
      anyFailure = true;
      const detail = err instanceof Error ? err.message : 'network failure';
      recordReceipt({
        network: net,
        status: 'FAILED',
        detail,
        attemptedAt: attemptIso,
        acceptedParts: []
      });
      results.push(`${net}: ${detail}`);
    }

    // Checkpoint after any intermediate external provider attempt so a mid-flight Worker crash
    // before the final destination never loses earlier confirmed receipts, while skipping redundant
    // checkpoints on single-destination posts or pre-HTTP missing-credential/capability rejections.
    if (netIdx < params.post.networks.length - 1) {
      await emitProgress();
    }
  }

  const deliveryResults = snapshotReceipts();
  const publishedDestinations = deliveryResults.filter((d) => d.status === 'PUBLISHED');
  for (const dest of publishedDestinations) {
    const topId = `tp-${params.post.id}-${dest.network}`;
    if (!params.workspace.topPosts.some((tp) => tp.id === topId)) {
      params.workspace.topPosts.unshift(
        buildUnmeasuredPostRow(
          {
            id: topId,
            blogId: params.post.blogId,
            network: dest.network,
            title: params.post.text.slice(0, 90),
            publishedAt: (dest.attemptedAt || nowIso).slice(0, 10),
            format: params.post.media.length > 0 ? params.post.media[0].type : 'Post'
          },
          new Date().toISOString()
        )
      );
    }
  }
  if (publishedDestinations.length > 0) {
    params.workspace.topPosts = params.workspace.topPosts.slice(0, 100);
  }

  const allSucceeded = !anyFailure && publishedDestinations.length > 0;
  params.post.status = allSucceeded ? 'PUBLISHED' : 'FAILED';
  params.post.deliveryResults = deliveryResults;
  const summaryNote = results.join('; ') || 'No target network succeeded';
  params.post.notes = summaryNote;
  return { allSucceeded, summaryNote, deliveryResults };
}

export interface OutboundReplyResult {
  status: 'SENT' | 'FAILED';
  providerMessageId?: string;
  detail: string;
  ambiguous?: boolean;
}

function buildMetaMessagingRecipient(params: {
  channelType: 'DM' | 'COMMENT' | 'REVIEW';
  recipientId?: string | null;
  commentId?: string | null;
}): { recipient: { id: string } | { comment_id: string } } | { error: string } {
  if (params.channelType === 'COMMENT') {
    if (params.commentId) {
      return { recipient: { comment_id: params.commentId } };
    }
    if (params.recipientId) {
      return { recipient: { id: params.recipientId } };
    }
    return { error: 'Missing external comment or recipient ID for private reply delivery' };
  }
  // Ordinary DM replies MUST target recipient.id, never comment_id
  if (!params.recipientId) {
    return { error: 'Missing external conversation recipient ID for DM delivery' };
  }
  return { recipient: { id: params.recipientId } };
}

export async function dispatchOutboundSocialReply(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  blogId: number;
  network: NetworkKey;
  channelType: 'DM' | 'COMMENT' | 'REVIEW';
  mode?: 'dm' | 'comment_reply';
  recipientId?: string | null;
  commentId?: string | null;
  text: string;
  idempotencyKey?: string;
}): Promise<OutboundReplyResult> {
  const storedCred = await params.repo.getOAuthCredential(params.blogId, params.network);
  if (
    !storedCred?.accessToken ||
    storedCred.accessToken.startsWith('public:') ||
    storedCred.accessToken.startsWith('apikey:')
  ) {
    return {
      status: 'FAILED',
      detail: `No connected write OAuth credential for ${params.network}`
    };
  }

  const cred = await ensureFreshOAuthCredential({
    repo: params.repo,
    env: params.env,
    cred: storedCred
  });

  const effectiveMode =
    params.mode ?? (params.channelType === 'DM' ? 'dm' : 'comment_reply');
  const jsonHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : {})
  };
  let requestDispatched = false;

  try {
    if (params.network === 'instagram') {
      const { rawToken, graphBase, targetNode } = resolveInstagramGraphContext(cred, params.env);
      if (effectiveMode === 'comment_reply' && params.commentId) {
        requestDispatched = true;
        const res = await fetchWithTimeout(
          `${graphBase}/${encodeURIComponent(params.commentId)}/replies`,
          {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({ message: params.text, access_token: rawToken })
          }
        );
        const body = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
        if (!res.ok) {
          return {
            status: 'FAILED',
            detail: body.error?.message || `Instagram comment reply HTTP ${res.status}`
          };
        }
        return { status: 'SENT', providerMessageId: body.id, detail: 'Delivered via Instagram Graph API' };
      }

      const target = buildMetaMessagingRecipient(params);
      if ('error' in target) {
        return { status: 'FAILED', detail: target.error };
      }
      requestDispatched = true;
      const res = await fetchWithTimeout(`${graphBase}/${targetNode}/messages`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          recipient: target.recipient,
          message: {
            text: params.text,
            ...(params.idempotencyKey ? { metadata: params.idempotencyKey } : {})
          },
          access_token: rawToken
        })
      });
      const body = (await res.json().catch(() => ({}))) as {
        message_id?: string;
        id?: string;
        error?: { message?: string };
      };
      if (!res.ok) {
        return {
          status: 'FAILED',
          detail: body.error?.message || `Instagram DM delivery HTTP ${res.status}`
        };
      }
      return {
        status: 'SENT',
        providerMessageId: body.message_id || body.id,
        detail: 'Delivered via Instagram Messaging API'
      };
    }

    if (params.network === 'facebook') {
      if (effectiveMode === 'comment_reply' && params.commentId) {
        requestDispatched = true;
        const res = await fetchWithTimeout(
          metaGraphUrl(`${encodeURIComponent(params.commentId)}/comments`, params.env),
          {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({ message: params.text, access_token: cred.accessToken })
          }
        );
        const body = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
        if (!res.ok) {
          return {
            status: 'FAILED',
            detail: body.error?.message || `Facebook comment reply HTTP ${res.status}`
          };
        }
        return { status: 'SENT', providerMessageId: body.id, detail: 'Delivered via Facebook Graph API' };
      }

      if (!cred.accountId) {
        return {
          status: 'FAILED',
          detail: 'Missing Facebook Page ID for outbound delivery'
        };
      }
      const target = buildMetaMessagingRecipient(params);
      if ('error' in target) {
        return { status: 'FAILED', detail: target.error };
      }
      requestDispatched = true;
      const res = await fetchWithTimeout(
        metaGraphUrl(`${encodeURIComponent(cred.accountId)}/messages`, params.env),
        {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({
            recipient: target.recipient,
            message: {
              text: params.text,
              ...(params.idempotencyKey ? { metadata: params.idempotencyKey } : {})
            },
            access_token: cred.accessToken
          })
        }
      );
      const body = (await res.json().catch(() => ({}))) as {
        message_id?: string;
        id?: string;
        error?: { message?: string };
      };
      if (!res.ok) {
        return {
          status: 'FAILED',
          detail: body.error?.message || `Facebook DM delivery HTTP ${res.status}`
        };
      }
      return {
        status: 'SENT',
        providerMessageId: body.message_id || body.id,
        detail: 'Delivered via Facebook Messenger API'
      };
    }

    if (params.network === 'threads' && params.commentId) {
      requestDispatched = true;
      const cRes = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me/threads?media_type=TEXT&text=${encodeURIComponent(params.text)}&reply_to_id=${encodeURIComponent(params.commentId)}&access_token=${encodeURIComponent(cred.accessToken)}`,
        { method: 'POST', headers: params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : undefined }
      );
      const cj = (await cRes.json().catch(() => ({}))) as { id?: string };
      if (!cRes.ok || !cj.id) {
        return { status: 'FAILED', detail: `Threads reply container HTTP ${cRes.status}` };
      }
      const pRes = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me/threads_publish?creation_id=${encodeURIComponent(cj.id)}&access_token=${encodeURIComponent(cred.accessToken)}`,
        { method: 'POST', headers: params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : undefined }
      );
      const pj = (await pRes.json().catch(() => ({}))) as { id?: string };
      if (!pRes.ok) {
        return { status: 'FAILED', detail: `Threads reply publish HTTP ${pRes.status}` };
      }
      return { status: 'SENT', providerMessageId: pj.id, detail: 'Delivered via Threads API' };
    }

    return {
      status: 'FAILED',
      detail: `Outbound reply API is not supported for ${params.network}`
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Outbound provider network error';
    // Any transport or connection failure after the outbound POST was dispatched leaves provider
    // acceptance unknown; mark ambiguous so the worker holds it for reconciliation instead of resending.
    return {
      status: 'FAILED',
      detail: errMsg,
      ambiguous: requestDispatched
    };
  }
}

async function appendFlowDeliveryReceiptToWorkspace(params: {
  repo: PlatformRepository;
  delivery: PendingFlowDeliveryRow;
  providerMessageId?: string | null;
  deliveryDetail: string;
  sentAt: string;
}): Promise<void> {
  const { delivery, providerMessageId, deliveryDetail, sentAt } = params;
  // Use a full SHA-256 digest of the complete deliveryKey so distinct deliveries sharing a
  // 48-character prefix never collide into one inbox message or execution record.
  const keyDigest = await sha256Hex(delivery.deliveryKey);
  const msgId = `fmsg-${keyDigest}`;
  const execId = `fex-${keyDigest}`;
  await runAtomicUserMutation(params.repo, delivery.userId, (fresh) => {
    const fl = fresh.workspace.flows.find((item) => item.id === delivery.flowId);
    const thread = fresh.workspace.inboxThreads.find((t) => t.id === delivery.threadId);
    let mutated = false;
    if (fl && !fl.executions.some((e) => e.id === execId)) {
      fl.executionsCount += 1;
      fl.executions.unshift({
        id: execId,
        triggeredBy: `${delivery.contactHandle}: "${delivery.triggerText.slice(0, 60)}"`,
        actionTaken: `Sent DM "${fl.dmText.slice(0, 50)}" (${deliveryDetail})`,
        status: 'SUCCESS',
        timestamp: sentAt
      });
      fl.executions = fl.executions.slice(0, 50);
      mutated = true;
    }
    if (
      thread &&
      !thread.messages.some(
        (m) => m.id === msgId || (providerMessageId && m.externalMessageId === providerMessageId)
      )
    ) {
      thread.messages.push({
        id: msgId,
        sender: 'operator',
        authorName: 'Automation Flow',
        text: delivery.dmPayload,
        sentAt,
        deliveryStatus: 'SENT',
        externalMessageId: providerMessageId ?? undefined,
        deliveryDetail
      });
      thread.updatedAt = sentAt;
      mutated = true;
    }
    return { save: mutated, value: true };
  });
  await params.repo.markFlowDeliveryInboxRecorded(delivery.deliveryKey);
}

export async function processPendingFlowDeliveries(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  deliveryKeys?: string[];
  onlyUserId?: number;
  limit?: number;
  nowMs?: number;
}): Promise<{ attempted: number; delivered: number; failed: number; cancelled: number; ambiguous: number }> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const staleIso = new Date(nowMs - 90 * 1000).toISOString();

  // 1. Reconcile expired SENDING claims without blindly re-sending an uncertain in-flight request
  const reconciled = await params.repo.reconcileStaleFlowDeliveries(staleIso, {
    onlyUserId: params.onlyUserId,
    limit: params.limit ?? 30
  });
  for (const amb of reconciled.markedAmbiguous) {
    await runAtomicUserMutation(params.repo, amb.userId, (fresh) => {
      const fl = fresh.workspace.flows.find((item) => item.id === amb.flowId);
      if (!fl) return { save: false, value: false };
      fl.executions.unshift({
        id: randomToken('fex', 4),
        triggeredBy: `${amb.contactHandle}: "${amb.triggerText.slice(0, 60)}"`,
        actionTaken: `Held in AMBIGUOUS state after in-flight interruption (no automatic duplicate send): ${amb.lastError || ''}`,
        status: 'FAILED',
        timestamp: nowIso
      });
      fl.executions = fl.executions.slice(0, 50);
      return { save: true, value: true };
    });
  }

  // 2. Finish recording inbox history for any durable receipts that succeeded before a process crash
  const unrecorded = await params.repo.listUnrecordedFlowReceipts({
    onlyUserId: params.onlyUserId,
    limit: params.limit ?? 30
  });
  for (const item of unrecorded) {
    await appendFlowDeliveryReceiptToWorkspace({
      repo: params.repo,
      delivery: item.delivery,
      providerMessageId: item.receipt.providerMessageId,
      deliveryDetail: item.receipt.deliveryDetail,
      sentAt: item.receipt.sentAt
    });
  }

  const due = await params.repo.listDueFlowDeliveries(nowIso, {
    deliveryKeys: params.deliveryKeys,
    onlyUserId: params.onlyUserId,
    limit: params.limit ?? 30
  });
  const globalMeta = due.length > 0 ? await params.repo.getGlobalMeta() : null;

  let attempted = 0;
  let delivered = 0;
  let failed = 0;
  let cancelled = 0;
  let ambiguous = reconciled.markedAmbiguous.length;

  for (const row of due) {
    const claimed = await params.repo.claimFlowDelivery(row.deliveryKey, 90);
    if (!claimed) continue;

    // Recheck live brand, flow, and global ENABLE_FLOWS eligibility right after claiming
    const owner = await params.repo.getUserById(row.userId);
    const flowsGloballyEnabled = isFeatureEnabledForAccount(owner, globalMeta, 'ENABLE_FLOWS');
    const activeBrand =
      owner && owner.status === 'ACTIVE'
        ? owner.workspace.brands.find((b) => b.blogId === row.blogId && !b.deleted)
        : null;
    const activeFlow = activeBrand
      ? owner!.workspace.flows.find(
          (f) => f.id === row.flowId && f.blogId === row.blogId && f.status === 'ACTIVE'
        )
      : null;

    if (!owner || owner.status !== 'ACTIVE' || !flowsGloballyEnabled || !activeBrand || !activeFlow) {
      const cancelReason = !owner || owner.status !== 'ACTIVE'
        ? 'Account inactive; cancelled queued automated DM.'
        : !flowsGloballyEnabled
          ? 'Automation Flows disabled globally (ENABLE_FLOWS=false); cancelled queued automated DM.'
          : !activeBrand
            ? 'Brand deleted; cancelled queued automated DM.'
            : 'Automation flow paused or removed; cancelled queued automated DM.';
      await params.repo.cancelFlowDelivery(row.deliveryKey, cancelReason);
      if (owner && !flowsGloballyEnabled) {
        await runAtomicUserMutation(params.repo, row.userId, (fresh) => {
          const fl = fresh.workspace.flows.find((item) => item.id === row.flowId);
          if (!fl) return { save: false, value: false };
          if (!Array.isArray(fl.executions)) fl.executions = [];
          fl.executions.unshift({
            id: randomToken('fex', 4),
            triggeredBy: `${row.contactHandle}: "${row.triggerText.slice(0, 60)}"`,
            actionTaken: cancelReason,
            status: 'SKIPPED',
            timestamp: nowIso
          });
          fl.executions = fl.executions.slice(0, 50);
          return { save: true, value: true };
        });
      }
      cancelled += 1;
      continue;
    }

    attempted += 1;

    let delivery: OutboundReplyResult;
    try {
      delivery = await dispatchOutboundSocialReply({
        repo: params.repo,
        env: params.env,
        blogId: row.blogId,
        network: row.network,
        channelType: 'COMMENT',
        mode: 'dm',
        recipientId: row.senderId,
        commentId: row.commentId,
        text: row.dmPayload,
        idempotencyKey: row.deliveryKey
      });
    } catch (err) {
      delivery = {
        status: 'FAILED',
        detail: err instanceof Error ? err.message : 'Outbound automation failed',
        ambiguous: true
      };
    }

    const attemptIso = new Date().toISOString();
    if (delivery.status === 'SENT') {
      // Persist durable receipt + SENT status FIRST before updating workspace inbox history
      await params.repo.recordFlowDeliverySent({
        deliveryKey: row.deliveryKey,
        providerMessageId: delivery.providerMessageId,
        deliveryDetail: delivery.detail,
        sentAt: attemptIso
      });
      delivered += 1;
      await appendFlowDeliveryReceiptToWorkspace({
        repo: params.repo,
        delivery: row,
        providerMessageId: delivery.providerMessageId,
        deliveryDetail: delivery.detail,
        sentAt: attemptIso
      });
    } else if (delivery.ambiguous) {
      ambiguous += 1;
      await params.repo.markFlowDeliveryAmbiguous(
        row.deliveryKey,
        `Uncertain provider response (${delivery.detail}); held in AMBIGUOUS state to avoid duplicate DM.`
      );
      await runAtomicUserMutation(params.repo, row.userId, (fresh) => {
        const fl = fresh.workspace.flows.find((item) => item.id === row.flowId);
        if (!fl) return { save: false, value: false };
        if (!Array.isArray(fl.executions)) fl.executions = [];
        fl.executions.unshift({
          id: randomToken('fex', 4),
          triggeredBy: `${row.contactHandle}: "${row.triggerText.slice(0, 60)}"`,
          actionTaken: `DM delivery outcome uncertain (held AMBIGUOUS for reconciliation): ${delivery.detail}`,
          status: 'FAILED',
          timestamp: attemptIso
        });
        fl.executions = fl.executions.slice(0, 50);
        return { save: true, value: true };
      });
    } else {
      failed += 1;
      const nextAttemptNumber = row.attempts + 1;
      const exhausted = nextAttemptNumber >= 5;
      const backoffSec = Math.min(900, 30 * Math.pow(2, row.attempts));
      const nextRetryAt = new Date(Date.now() + backoffSec * 1000).toISOString();
      await params.repo.failFlowDelivery(row.deliveryKey, delivery.detail, nextRetryAt, exhausted);

      await runAtomicUserMutation(params.repo, row.userId, (fresh) => {
        const fl = fresh.workspace.flows.find((item) => item.id === row.flowId);
        if (!fl) return { save: false, value: false };
        if (!Array.isArray(fl.executions)) fl.executions = [];
        fl.executions.unshift({
          id: randomToken('fex', 4),
          triggeredBy: `${row.contactHandle}: "${row.triggerText.slice(0, 60)}"`,
          actionTaken: exhausted
            ? `DM delivery exhausted after ${nextAttemptNumber} attempts: ${delivery.detail}`
            : `DM delivery attempt ${nextAttemptNumber} failed (retry scheduled): ${delivery.detail}`,
          status: 'FAILED',
          timestamp: attemptIso
        });
        fl.executions = fl.executions.slice(0, 50);
        return { save: true, value: true };
      });
    }
  }

  return { attempted, delivered, failed, cancelled, ambiguous };
}

export async function verifyWebhookSignature(
  secret: string | undefined,
  rawBody: string,
  signatureHeader: string | undefined
): Promise<boolean> {
  if (!secret || !signatureHeader) return false;
  const cleanSig = signatureHeader.replace(/^sha256=/i, '').trim().toLowerCase();
  const expected = (await hmacSha256Hex(secret, rawBody)).toLowerCase();
  return timingSafeEqualStr(expected, cleanSig);
}
