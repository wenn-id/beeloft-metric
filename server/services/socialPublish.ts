import { fetchWithTimeout } from '../security/authGuard.js';
import { hmacSha256Hex, timingSafeEqualStr } from '../security/crypto.js';
import { ensureFreshOAuthCredential, resolveInstagramGraphContext } from './socialTransport.js';
import type {
  BeeloftDatabase,
  EdgeEnv,
  NetworkKey,
  OAuthCredentialRow,
  PlannerPost,
  PlatformRepository,
  PostDeliveryResult
} from '../types.js';

export interface NetworkPublishCapability {
  supportsImage: boolean;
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

export function validatePostDestinationCapabilities(
  post: Pick<PlannerPost, 'text' | 'firstComment' | 'media'>,
  net: NetworkKey
):
  | { ok: true; acceptedParts: string[] }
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
  const hasImage = post.media.some((m) => m.type === 'IMAGE');
  const hasVideo = post.media.some((m) => m.type === 'VIDEO');
  const hasFirstComment = Boolean(post.firstComment?.trim());

  if (hasImage && !cap.supportsImage) unsupportedParts.push('image');
  if (hasVideo && !cap.supportsVideo) unsupportedParts.push('video');
  if (hasFirstComment && !cap.supportsFirstComment) unsupportedParts.push('firstComment');

  if (unsupportedParts.length > 0) {
    return {
      ok: false,
      status: 'UNSUPPORTED',
      detail: `Destination ${net} does not support: ${unsupportedParts.join(', ')}`,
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
  if (hasImage && cap.supportsImage) acceptedParts.push('image');
  if (hasVideo && cap.supportsVideo) acceptedParts.push('video');
  if (hasFirstComment && cap.supportsFirstComment) acceptedParts.push('firstComment');
  return { ok: true, acceptedParts };
}

export async function publishPostToConnectedNetworks(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  workspace: BeeloftDatabase;
  post: PlannerPost;
  onDestinationResult?: (partialResults: PostDeliveryResult[]) => Promise<void>;
}): Promise<{ allSucceeded: boolean; summaryNote: string; deliveryResults: PostDeliveryResult[] }> {
  const results: string[] = [];
  const deliveryResults: PostDeliveryResult[] = [];
  let anyFailure = params.post.networks.length === 0;
  const nowIso = new Date().toISOString();

  // Preserve previously accepted destination receipts so partial retries never duplicate sends
  const priorPublished = new Map<NetworkKey, PostDeliveryResult>();
  for (const prev of params.post.deliveryResults ?? []) {
    if (prev.status === 'PUBLISHED') {
      priorPublished.set(prev.network, prev);
    }
  }

  const emitProgress = async () => {
    if (params.onDestinationResult) {
      await params.onDestinationResult(deliveryResults.map((item) => ({ ...item })));
    }
  };

  for (const net of params.post.networks) {
    const existingReceipt = priorPublished.get(net);
    if (existingReceipt) {
      deliveryResults.push({ ...existingReceipt });
      results.push(`${net}: already published (skipped duplicate)`);
      continue;
    }

    const capCheck = validatePostDestinationCapabilities(params.post, net);
    if (!capCheck.ok) {
      anyFailure = true;
      deliveryResults.push({
        network: net,
        status: capCheck.status,
        detail: capCheck.detail,
        attemptedAt: nowIso,
        acceptedParts: [],
        unsupportedParts: capCheck.unsupportedParts.length > 0 ? capCheck.unsupportedParts : undefined
      });
      results.push(`${net}: ${capCheck.status.toLowerCase()} (${capCheck.detail})`);
      await emitProgress();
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
      deliveryResults.push({
        network: net,
        status: 'FAILED',
        detail,
        attemptedAt: nowIso,
        acceptedParts: []
      });
      results.push(`${net}: failed (${detail})`);
      await emitProgress();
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
          deliveryResults.push({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`twitter: ${detail}`);
        } else {
          deliveryResults.push({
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
          deliveryResults.push({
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
            deliveryResults.push({
              network: net,
              status: 'FAILED',
              detail,
              attemptedAt: attemptIso,
              acceptedParts: []
            });
            results.push(`bluesky: ${detail}`);
          } else {
            deliveryResults.push({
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
          deliveryResults.push({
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
            deliveryResults.push({
              network: net,
              status: 'FAILED',
              detail,
              attemptedAt: attemptIso,
              acceptedParts: []
            });
            results.push(`threads: ${detail}`);
          } else {
            deliveryResults.push({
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
          deliveryResults.push({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`facebook: ${detail}`);
        } else {
          const res = await fetchWithTimeout(`https://graph.facebook.com/v20.0/${encodeURIComponent(cred.accountId)}/feed`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message: params.post.text,
              access_token: cred.accessToken
            })
          });
          const body = (await res.json().catch(() => ({}))) as { id?: string; post_id?: string };
          if (!res.ok) {
            anyFailure = true;
            const detail = `HTTP ${res.status}`;
            deliveryResults.push({
              network: net,
              status: 'FAILED',
              detail,
              attemptedAt: attemptIso,
              acceptedParts: []
            });
            results.push(`facebook: ${detail}`);
          } else {
            deliveryResults.push({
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
        const mediaItem = params.post.media.find((m) => m.type === 'IMAGE');
        const mediaUrl = mediaItem?.url;
        if (!cred.accessToken.startsWith('igdirect:') && !cred.accountId) {
          anyFailure = true;
          const detail = 'Connected Instagram credential is missing Business Account ID';
          deliveryResults.push({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`instagram: ${detail}`);
        } else if (!mediaUrl) {
          anyFailure = true;
          const detail = 'media attachment required by Instagram Graph API';
          deliveryResults.push({
            network: net,
            status: 'FAILED',
            detail,
            attemptedAt: attemptIso,
            acceptedParts: []
          });
          results.push(`instagram: ${detail}`);
        } else {
          const { rawToken, graphBase, targetNode } = resolveInstagramGraphContext(cred);
          const containerRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              image_url: mediaUrl,
              caption: params.post.text,
              access_token: rawToken
            })
          });
          const containerJson = (await containerRes.json().catch(() => ({}))) as { id?: string };
          if (!containerRes.ok || !containerJson.id) {
            anyFailure = true;
            const detail = `container error HTTP ${containerRes.status}`;
            deliveryResults.push({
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
                creation_id: containerJson.id,
                access_token: rawToken
              })
            });
            const pubJson = (await pubRes.json().catch(() => ({}))) as { id?: string };
            if (!pubRes.ok) {
              anyFailure = true;
              const detail = `publish HTTP ${pubRes.status}`;
              deliveryResults.push({
                network: net,
                status: 'FAILED',
                detail,
                attemptedAt: attemptIso,
                acceptedParts: []
              });
              results.push(`instagram: ${detail}`);
            } else {
              deliveryResults.push({
                network: net,
                status: 'PUBLISHED',
                detail: 'Posted live',
                attemptedAt: attemptIso,
                providerPostId: pubJson.id || containerJson.id,
                acceptedParts: capCheck.acceptedParts
              });
              results.push('instagram: posted live');
            }
          }
        }
      } else if (net === 'linkedin') {
        if (!cred.accountId) {
          anyFailure = true;
          const detail = 'Connected LinkedIn credential is missing member URN ID';
          deliveryResults.push({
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
            deliveryResults.push({
              network: net,
              status: 'FAILED',
              detail,
              attemptedAt: attemptIso,
              acceptedParts: []
            });
            results.push(`linkedin: ${detail}`);
          } else {
            deliveryResults.push({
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
      deliveryResults.push({
        network: net,
        status: 'FAILED',
        detail,
        attemptedAt: attemptIso,
        acceptedParts: []
      });
      results.push(`${net}: ${detail}`);
    }

    await emitProgress();
  }

  const publishedDestinations = deliveryResults.filter((d) => d.status === 'PUBLISHED');
  for (const dest of publishedDestinations) {
    const topId = `tp-${params.post.id}-${dest.network}`;
    if (!params.workspace.topPosts.some((tp) => tp.id === topId)) {
      params.workspace.topPosts.unshift({
        id: topId,
        blogId: params.post.blogId,
        network: dest.network,
        title: params.post.text.slice(0, 90),
        publishedAt: (dest.attemptedAt || nowIso).slice(0, 10),
        format: params.post.media.length > 0 ? params.post.media[0].type : 'Post',
        impressions: 0,
        reach: 0,
        engagementRate: 0,
        clicks: 0
      });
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

  try {
    if (params.network === 'instagram') {
      const { rawToken, graphBase, targetNode } = resolveInstagramGraphContext(cred);
      if (effectiveMode === 'comment_reply' && params.commentId) {
        const res = await fetchWithTimeout(
          `${graphBase}/${encodeURIComponent(params.commentId)}/replies`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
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
      const res = await fetchWithTimeout(`${graphBase}/${targetNode}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: target.recipient,
          message: { text: params.text },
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
        const res = await fetchWithTimeout(
          `https://graph.facebook.com/v20.0/${encodeURIComponent(params.commentId)}/comments`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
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
      const res = await fetchWithTimeout(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(cred.accountId)}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipient: target.recipient,
            message: { text: params.text },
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
      const cRes = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me/threads?media_type=TEXT&text=${encodeURIComponent(params.text)}&reply_to_id=${encodeURIComponent(params.commentId)}&access_token=${encodeURIComponent(cred.accessToken)}`,
        { method: 'POST' }
      );
      const cj = (await cRes.json().catch(() => ({}))) as { id?: string };
      if (!cRes.ok || !cj.id) {
        return { status: 'FAILED', detail: `Threads reply container HTTP ${cRes.status}` };
      }
      const pRes = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me/threads_publish?creation_id=${encodeURIComponent(cj.id)}&access_token=${encodeURIComponent(cred.accessToken)}`,
        { method: 'POST' }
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
    return {
      status: 'FAILED',
      detail: err instanceof Error ? err.message : 'Outbound provider network error'
    };
  }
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
