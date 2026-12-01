import { fetchWithTimeout, sanitizePublicHttpsUrl } from '../security/authGuard.js';
import { hmacSha256Hex, randomToken, sha256Base64Url, timingSafeEqualStr } from '../security/crypto.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import type {
  BeeloftDatabase,
  Brand,
  DailyMetricPoint,
  EdgeEnv,
  EvolutionPostRow,
  NetworkKey,
  OAuthAppProviderKey,
  OAuthCredentialRow,
  PlannerPost,
  PlatformGlobalMeta,
  PlatformRepository,
  PostDeliveryResult
} from '../types.js';

export interface OAuthProviderStatus {
  network: NetworkKey;
  providerGroup: OAuthAppProviderKey | 'direct';
  oauthSupported: boolean;
  configured: boolean;
  directInstagramConfigured?: boolean;
  source: 'env' | 'admin' | 'none';
  envHint: string;
  callbackUrl: string;
  directAuthLabel: string;
  directAuthPlaceholder: string;
  directAuthHelp: string;
  allowPublicHandle?: boolean;
}

export interface WebsiteVerificationResult {
  url: string;
  domain: string;
  reachable: boolean;
  statusCode: number;
  pageTitle: string | null;
  trackerDetected: boolean;
  keyMatched: boolean;
  trackingKey: string;
  error?: string;
}

export interface ChannelSyncSummary {
  syncedNetworks: string[];
  skippedNetworks: string[];
  details: Record<string, string>;
}

export function resolveProviderCredentials(
  provider: OAuthAppProviderKey,
  env?: EdgeEnv,
  globalMeta?: PlatformGlobalMeta | null
): { clientId: string; clientSecret: string; source: 'env' | 'admin' | 'none' } {
  const envMap: Record<OAuthAppProviderKey, [string | undefined, string | undefined]> = {
    meta: [env?.META_APP_ID, env?.META_APP_SECRET],
    instagram: [env?.INSTAGRAM_APP_ID, env?.INSTAGRAM_APP_SECRET],
    threads: [env?.THREADS_APP_ID, env?.THREADS_APP_SECRET],
    google: [env?.GOOGLE_CLIENT_ID, env?.GOOGLE_CLIENT_SECRET],
    tiktok: [env?.TIKTOK_CLIENT_KEY, env?.TIKTOK_CLIENT_SECRET],
    twitter: [env?.X_CLIENT_ID, env?.X_CLIENT_SECRET],
    linkedin: [env?.LINKEDIN_CLIENT_ID, env?.LINKEDIN_CLIENT_SECRET],
    pinterest: [env?.PINTEREST_APP_ID, env?.PINTEREST_APP_SECRET],
    twitch: [env?.TWITCH_CLIENT_ID, env?.TWITCH_CLIENT_SECRET]
  };
  const [envId, envSecret] = envMap[provider];
  if (envId?.trim() && envSecret?.trim()) {
    return { clientId: envId.trim(), clientSecret: envSecret.trim(), source: 'env' };
  }
  const adminPair = globalMeta?.oauthAppConfig?.[provider];
  if (adminPair?.clientId?.trim() && adminPair?.clientSecret?.trim()) {
    return {
      clientId: adminPair.clientId.trim(),
      clientSecret: adminPair.clientSecret.trim(),
      source: 'admin'
    };
  }
  return { clientId: '', clientSecret: '', source: 'none' };
}

function resolveInstagramGraphContext(cred: OAuthCredentialRow): {
  isDirectIg: boolean;
  rawToken: string;
  graphBase: string;
  targetNode: string;
} {
  const isDirectIg = cred.accessToken.startsWith('igdirect:');
  const rawToken = isDirectIg ? cred.accessToken.slice('igdirect:'.length) : cred.accessToken;
  const graphBase = isDirectIg
    ? 'https://graph.instagram.com/v21.0'
    : 'https://graph.facebook.com/v20.0';
  const targetNode = isDirectIg ? 'me' : encodeURIComponent(cred.accountId || '');
  return { isDirectIg, rawToken, graphBase, targetNode };
}

export function listOAuthProviderStatuses(
  env?: EdgeEnv,
  globalMeta?: PlatformGlobalMeta | null,
  origin = 'https://beeloftmetric.biz.id'
): OAuthProviderStatus[] {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const meta = resolveProviderCredentials('meta', env, globalMeta);
  const igDirect = resolveProviderCredentials('instagram', env, globalMeta);
  const threads = resolveProviderCredentials('threads', env, globalMeta);
  const google = resolveProviderCredentials('google', env, globalMeta);
  const tiktok = resolveProviderCredentials('tiktok', env, globalMeta);
  const twitter = resolveProviderCredentials('twitter', env, globalMeta);
  const linkedin = resolveProviderCredentials('linkedin', env, globalMeta);
  const pinterest = resolveProviderCredentials('pinterest', env, globalMeta);
  const twitch = resolveProviderCredentials('twitch', env, globalMeta);

  const cb = (net: NetworkKey) => `${cleanOrigin}/api/v2/oauth/${net}/callback`;

  return [
    {
      network: 'web',
      providerGroup: 'direct',
      oauthSupported: false,
      configured: true,
      source: 'env',
      envHint: 'First-party tracker.js',
      callbackUrl: `${cleanOrigin}/s/collect`,
      directAuthLabel: 'Website domain',
      directAuthPlaceholder: 'https://your-site.com',
      directAuthHelp: 'Install tracker.js in your site <head> and verify live.'
    },
    {
      network: 'instagram',
      providerGroup: 'meta',
      oauthSupported: true,
      configured: meta.source !== 'none' || igDirect.source !== 'none',
      directInstagramConfigured: igDirect.source !== 'none',
      source: meta.source !== 'none' ? meta.source : igDirect.source,
      envHint: 'META_APP_ID / INSTAGRAM_APP_ID',
      callbackUrl: cb('instagram'),
      directAuthLabel: 'Meta Graph API Access Token',
      directAuthPlaceholder: 'EAAG... (Long-Lived User or Page Token)',
      directAuthHelp: 'Connect via Instagram Business Login or via Facebook Page.'
    },
    {
      network: 'facebook',
      providerGroup: 'meta',
      oauthSupported: true,
      configured: meta.source !== 'none',
      source: meta.source,
      envHint: 'META_APP_ID + META_APP_SECRET',
      callbackUrl: cb('facebook'),
      directAuthLabel: 'Meta Page / User Access Token',
      directAuthPlaceholder: 'EAAG... (Page Access Token)',
      directAuthHelp: 'Verifies your Facebook Page, fan count, daily impressions, and published posts.'
    },
    {
      network: 'metaAds',
      providerGroup: 'meta',
      oauthSupported: true,
      configured: meta.source !== 'none',
      source: meta.source,
      envHint: 'META_APP_ID + META_APP_SECRET',
      callbackUrl: cb('metaAds'),
      directAuthLabel: 'Meta Marketing API Access Token',
      directAuthPlaceholder: 'EAAG... (with ads_read scope)',
      directAuthHelp: 'Auto-discovers your Meta Ad Account, 30d daily spend/impressions/clicks, and active campaigns.'
    },
    {
      network: 'threads',
      providerGroup: 'threads',
      oauthSupported: true,
      configured: threads.source !== 'none',
      source: threads.source,
      envHint: 'THREADS_APP_ID + THREADS_APP_SECRET',
      callbackUrl: cb('threads'),
      directAuthLabel: 'Threads OAuth2',
      directAuthPlaceholder: '',
      directAuthHelp: 'Sign in directly with your Threads account.'
    },
    {
      network: 'youtube',
      providerGroup: 'google',
      oauthSupported: true,
      configured: google.source !== 'none',
      source: google.source,
      envHint: 'GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET',
      callbackUrl: cb('youtube'),
      directAuthLabel: 'YouTube Data API v3 Key (AIza...) or Google OAuth Token',
      directAuthPlaceholder: 'AIzaSy... (or Google ya29... OAuth token)',
      directAuthHelp: 'Enter your real @channel handle + YouTube Data API v3 Key (or Google OAuth2) to pull real subscribers, views, and videos.'
    },
    {
      network: 'gmb',
      providerGroup: 'google',
      oauthSupported: true,
      configured: google.source !== 'none',
      source: google.source,
      envHint: 'GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET',
      callbackUrl: cb('gmb'),
      directAuthLabel: 'Google OAuth2 Access Token',
      directAuthPlaceholder: 'ya29... (business.manage scope)',
      directAuthHelp: 'Verifies your Google Business Profile account via Google OAuth2.'
    },
    {
      network: 'googleAds',
      providerGroup: 'google',
      oauthSupported: true,
      configured: google.source !== 'none',
      source: google.source,
      envHint: 'GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET',
      callbackUrl: cb('googleAds'),
      directAuthLabel: 'Google OAuth2 Access Token',
      directAuthPlaceholder: 'ya29... (adwords scope)',
      directAuthHelp: 'Verifies your Google Ads account via Google OAuth2.'
    },
    {
      network: 'tiktok',
      providerGroup: 'tiktok',
      oauthSupported: true,
      configured: tiktok.source !== 'none',
      source: tiktok.source,
      envHint: 'TIKTOK_CLIENT_KEY + TIKTOK_CLIENT_SECRET',
      callbackUrl: cb('tiktok'),
      directAuthLabel: 'TikTok Open API Access Token',
      directAuthPlaceholder: 'act.... (user.info.stats + video.list)',
      directAuthHelp: 'Pulls real followers, total likes, and recent TikTok video views & engagement.'
    },
    {
      network: 'tiktokAds',
      providerGroup: 'tiktok',
      oauthSupported: true,
      configured: tiktok.source !== 'none',
      source: tiktok.source,
      envHint: 'TIKTOK_CLIENT_KEY + TIKTOK_CLIENT_SECRET',
      callbackUrl: cb('tiktokAds'),
      directAuthLabel: 'TikTok Ads Access Token',
      directAuthPlaceholder: 'Paste TikTok Business Access Token',
      directAuthHelp: 'Verifies your TikTok Business account credentials.'
    },
    {
      network: 'twitter',
      providerGroup: 'twitter',
      oauthSupported: true,
      configured: twitter.source !== 'none',
      source: twitter.source,
      envHint: 'X_CLIENT_ID + X_CLIENT_SECRET',
      callbackUrl: cb('twitter'),
      directAuthLabel: 'X (Twitter) OAuth2 Bearer or User Token',
      directAuthPlaceholder: 'AAAA... (Bearer Token) or OAuth2 User Token',
      directAuthHelp: 'Pulls real followers, recent tweets, impressions, likes, and retweets via X API v2.'
    },
    {
      network: 'linkedin',
      providerGroup: 'linkedin',
      oauthSupported: true,
      configured: linkedin.source !== 'none',
      source: linkedin.source,
      envHint: 'LINKEDIN_CLIENT_ID + LINKEDIN_CLIENT_SECRET',
      callbackUrl: cb('linkedin'),
      directAuthLabel: 'LinkedIn OAuth2 Access Token',
      directAuthPlaceholder: 'AQV... (openid profile w_member_social)',
      directAuthHelp: 'Verifies your LinkedIn profile via LinkedIn OAuth2 and enables live publishing.'
    },
    {
      network: 'bluesky',
      providerGroup: 'direct',
      oauthSupported: false,
      configured: true,
      source: 'env',
      envHint: 'AT Protocol (Live Public + App Password)',
      callbackUrl: 'https://bsky.social/xrpc/com.atproto.server.createSession',
      directAuthLabel: 'Bluesky App Password (optional for read-only analytics)',
      directAuthPlaceholder: 'xxxx-xxxx-xxxx-xxxx (leave empty for public read-only sync)',
      directAuthHelp: 'Works live right away: enter your real handle (e.g. name.bsky.social). Add an App Password to also publish live posts.',
      allowPublicHandle: true
    },
    {
      network: 'pinterest',
      providerGroup: 'pinterest',
      oauthSupported: true,
      configured: pinterest.source !== 'none',
      source: pinterest.source,
      envHint: 'PINTEREST_APP_ID + PINTEREST_APP_SECRET',
      callbackUrl: cb('pinterest'),
      directAuthLabel: 'Pinterest OAuth2',
      directAuthPlaceholder: '',
      directAuthHelp: 'Sign in directly with your Pinterest account.'
    },
    {
      network: 'twitch',
      providerGroup: 'twitch',
      oauthSupported: true,
      configured: twitch.source !== 'none',
      source: twitch.source,
      envHint: 'TWITCH_CLIENT_ID + TWITCH_CLIENT_SECRET',
      callbackUrl: cb('twitch'),
      directAuthLabel: 'Twitch OAuth2',
      directAuthPlaceholder: '',
      directAuthHelp: 'Sign in directly with your Twitch account.'
    }
  ];
}

export function buildOAuthPopupBridgeHtml(params: {
  origin: string;
  ok: boolean;
  network: string;
  accountHandle?: string | null;
  error?: string;
  fallbackRedirectUrl: string;
}): string {
  const payload = JSON.stringify({
    type: 'bm-oauth-result',
    ok: params.ok,
    network: params.network,
    accountHandle: params.accountHandle || null,
    error: params.error || null
  }).replace(/</g, '\\u003c');
  const targetOrigin = JSON.stringify(params.origin.replace(/\/+$/, '')).replace(/</g, '\\u003c');
  const fallback = JSON.stringify(params.fallbackRedirectUrl).replace(/</g, '\\u003c');
  const statusText = params.ok
    ? `Connected ${params.network}${params.accountHandle ? ` (${params.accountHandle})` : ''}. Closing window...`
    : `Authorization did not complete. Returning to BeeloftMetric...`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>BeeloftMetric Authorization</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b0c10; color: #f5f7fa; font-family: system-ui, -apple-system, sans-serif; }
    .box { max-width: 360px; text-align: center; padding: 24px; border-radius: 16px; background: #141720; border: 1px solid #262b3a; }
    p { margin: 0; font-size: 14px; line-height: 1.5; color: #cbd2df; }
  </style>
</head>
<body>
  <div class="box"><p>${statusText.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p></div>
  <script>
    (function () {
      var msg = ${payload};
      var origin = ${targetOrigin};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(msg, origin);
          window.close();
          setTimeout(function () { window.close(); }, 180);
          return;
        }
      } catch (_) {}
      window.location.replace(${fallback});
    })();
  </script>
</body>
</html>`;
}

export async function buildOAuthAuthorizeUrl(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  userId: number;
  blogId: number;
  network: NetworkKey;
  origin: string;
  mode?: 'popup' | 'redirect';
  authMethod?: 'instagram' | 'facebook';
}): Promise<{ authorizeUrl: string } | { error: string }> {
  const { env, network, origin, userId, blogId, repo } = params;
  const globalMeta = await repo.getGlobalMeta();
  const callbackUri = `${origin.replace(/\/+$/, '')}/api/v2/oauth/${network}/callback`;
  const isPopup = params.mode === 'popup';
  const isIgDirect = network === 'instagram' && params.authMethod === 'instagram';
  const statePrefix = isPopup ? (isIgDirect ? 'oaspig' : 'oasp') : (isIgDirect ? 'oasig' : 'oas');
  const state = randomToken(statePrefix, 16);
  let codeVerifier: string | null = null;
  let authorizeUrl = '';

  if (isIgDirect) {
    const ig = resolveProviderCredentials('instagram', env, globalMeta);
    if (!ig.clientId || !ig.clientSecret) {
      return {
        error:
          'Instagram Business Login OAuth is not activated yet. Save INSTAGRAM_APP_ID + INSTAGRAM_APP_SECRET in Backoffice OAuth2 Providers.'
      };
    }
    const u = new URL('https://www.instagram.com/oauth/authorize');
    u.searchParams.set('enable_fb_login', '0');
    u.searchParams.set('force_authentication', '1');
    u.searchParams.set('client_id', ig.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set(
      'scope',
      'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_content_publish,instagram_business_manage_insights'
    );
    u.searchParams.set('state', state);
    authorizeUrl = u.toString();
  } else if (network === 'instagram' || network === 'facebook' || network === 'metaAds') {
    const meta = resolveProviderCredentials('meta', env, globalMeta);
    if (!meta.clientId || !meta.clientSecret) {
      return {
        error:
          'Meta / Facebook OAuth2 is not activated yet. Add META_APP_ID + META_APP_SECRET in Backoffice OAuth2 Providers or Cloudflare secrets.'
      };
    }
    const scopes =
      network === 'metaAds'
        ? 'ads_read,ads_management,pages_show_list'
        : 'pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,instagram_manage_insights,instagram_manage_messages';
    const u = new URL('https://www.facebook.com/v24.0/dialog/oauth');
    u.searchParams.set('client_id', meta.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('state', state);
    u.searchParams.set('scope', scopes);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('auth_type', 'rerequest');
    authorizeUrl = u.toString();
  } else if (network === 'threads') {
    const th = resolveProviderCredentials('threads', env, globalMeta);
    if (!th.clientId || !th.clientSecret) {
      return {
        error:
          'Threads OAuth2 is not activated yet. Add THREADS_APP_ID + THREADS_APP_SECRET in Backoffice OAuth2 Providers or Cloudflare secrets.'
      };
    }
    const u = new URL('https://threads.net/oauth/authorize');
    u.searchParams.set('client_id', th.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('scope', 'threads_basic,threads_content_publish,threads_manage_insights');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('state', state);
    authorizeUrl = u.toString();
  } else if (network === 'tiktok' || network === 'tiktokAds') {
    const tt = resolveProviderCredentials('tiktok', env, globalMeta);
    if (!tt.clientId || !tt.clientSecret) {
      return {
        error:
          'TikTok OAuth2 app credentials are not configured yet. Add TIKTOK_CLIENT_KEY + TIKTOK_CLIENT_SECRET in Backoffice OAuth Setup or Cloudflare secrets.'
      };
    }
    const u = new URL('https://www.tiktok.com/v2/auth/authorize/');
    u.searchParams.set('client_key', tt.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('state', state);
    u.searchParams.set('scope', 'user.info.basic,user.info.stats,video.list');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('disable_auto_auth', '1');
    authorizeUrl = u.toString();
  } else if (network === 'youtube' || network === 'gmb' || network === 'googleAds') {
    const gg = resolveProviderCredentials('google', env, globalMeta);
    if (!gg.clientId || !gg.clientSecret) {
      return {
        error:
          'Google OAuth2 app credentials are not configured yet. Add GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET in Backoffice OAuth Setup or Cloudflare secrets.'
      };
    }
    const scope =
      network === 'youtube'
        ? 'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload'
        : network === 'gmb'
          ? 'https://www.googleapis.com/auth/business.manage https://www.googleapis.com/auth/userinfo.email'
          : 'https://www.googleapis.com/auth/adwords https://www.googleapis.com/auth/userinfo.email';
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.searchParams.set('client_id', gg.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('access_type', 'offline');
    u.searchParams.set('prompt', 'consent');
    u.searchParams.set('scope', scope);
    u.searchParams.set('state', state);
    authorizeUrl = u.toString();
  } else if (network === 'twitter') {
    const tw = resolveProviderCredentials('twitter', env, globalMeta);
    if (!tw.clientId || !tw.clientSecret) {
      return {
        error:
          'X (Twitter) OAuth2 app credentials are not configured yet. Add X_CLIENT_ID + X_CLIENT_SECRET in Backoffice OAuth Setup or Cloudflare secrets.'
      };
    }
    codeVerifier = randomToken('pkce', 24);
    const challenge = await sha256Base64Url(codeVerifier);
    const u = new URL('https://twitter.com/i/oauth2/authorize');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', tw.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('scope', 'tweet.read tweet.write users.read offline.access');
    u.searchParams.set('state', state);
    u.searchParams.set('code_challenge', challenge);
    u.searchParams.set('code_challenge_method', 'S256');
    authorizeUrl = u.toString();
  } else if (network === 'linkedin') {
    const li = resolveProviderCredentials('linkedin', env, globalMeta);
    if (!li.clientId || !li.clientSecret) {
      return {
        error:
          'LinkedIn OAuth2 is not activated yet. Add LINKEDIN_CLIENT_ID + LINKEDIN_CLIENT_SECRET in Backoffice OAuth2 Providers or Cloudflare secrets.'
      };
    }
    const u = new URL('https://www.linkedin.com/oauth/v2/authorization');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', li.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('state', state);
    u.searchParams.set('scope', 'openid profile email w_member_social');
    authorizeUrl = u.toString();
  } else if (network === 'pinterest') {
    const pi = resolveProviderCredentials('pinterest', env, globalMeta);
    if (!pi.clientId || !pi.clientSecret) {
      return {
        error:
          'Pinterest OAuth2 is not activated yet. Add PINTEREST_APP_ID + PINTEREST_APP_SECRET in Backoffice OAuth2 Providers or Cloudflare secrets.'
      };
    }
    const u = new URL('https://www.pinterest.com/oauth/');
    u.searchParams.set('client_id', pi.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'user_accounts:read,boards:read,pins:read,pins:write');
    u.searchParams.set('state', state);
    authorizeUrl = u.toString();
  } else if (network === 'twitch') {
    const tv = resolveProviderCredentials('twitch', env, globalMeta);
    if (!tv.clientId || !tv.clientSecret) {
      return {
        error:
          'Twitch OAuth2 is not activated yet. Add TWITCH_CLIENT_ID + TWITCH_CLIENT_SECRET in Backoffice OAuth2 Providers or Cloudflare secrets.'
      };
    }
    const u = new URL('https://id.twitch.tv/oauth2/authorize');
    u.searchParams.set('client_id', tv.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'user:read:email moderator:read:followers');
    u.searchParams.set('state', state);
    authorizeUrl = u.toString();
  } else {
    return { error: `Direct OAuth2 redirect is not used for ${network}.` };
  }

  await repo.saveOAuthState({
    state,
    userId,
    blogId,
    network,
    codeVerifier,
    redirectOrigin: origin.replace(/\/+$/, ''),
    createdAt: new Date().toISOString()
  });

  return { authorizeUrl };
}

function upsertDailyPoint(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  date: string,
  patch: Partial<Omit<DailyMetricPoint, 'date'>>
): void {
  const blogKey = String(blogId);
  if (!workspace.metricsSeries[blogKey]) {
    workspace.metricsSeries[blogKey] = {};
  }
  if (!workspace.metricsSeries[blogKey][network]) {
    workspace.metricsSeries[blogKey][network] = [];
  }
  const list = workspace.metricsSeries[blogKey][network];
  let pt = list.find((item) => item.date === date);
  if (!pt) {
    pt = { date, impressions: 0, reach: 0, followers: 0, interactions: 0, clicks: 0 };
    list.push(pt);
  }
  if (typeof patch.impressions === 'number') pt.impressions = Math.max(0, Math.round(patch.impressions));
  if (typeof patch.reach === 'number') pt.reach = Math.max(0, Math.round(patch.reach));
  if (typeof patch.followers === 'number') pt.followers = Math.max(0, Math.round(patch.followers));
  if (typeof patch.interactions === 'number') pt.interactions = Math.max(0, Math.round(patch.interactions));
  if (typeof patch.clicks === 'number') pt.clicks = Math.max(0, Math.round(patch.clicks));
  list.sort((a, b) => a.date.localeCompare(b.date));
}

function upsertTopPosts(workspace: BeeloftDatabase, incoming: EvolutionPostRow[]): void {
  if (incoming.length === 0) return;
  const byId = new Map<string, EvolutionPostRow>();
  for (const row of workspace.topPosts) {
    byId.set(row.id, row);
  }
  for (const row of incoming) {
    byId.set(row.id, row);
  }
  workspace.topPosts = Array.from(byId.values())
    .sort((a, b) => b.impressions - a.impressions || b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, 120);
}

export function recordInitialMetricSnapshot(
  workspace: BeeloftDatabase,
  brand: Brand,
  network: NetworkKey,
  followersCount = 0
): void {
  const today = new Date().toISOString().slice(0, 10);
  const blogKey = String(brand.blogId);
  if (!workspace.metricsSeries[blogKey]?.[network]?.length) {
    upsertDailyPoint(workspace, brand.blogId, network, today, { followers: followersCount });
  } else if (followersCount > 0) {
    upsertDailyPoint(workspace, brand.blogId, network, today, { followers: followersCount });
  }
}

export async function exchangeOAuthCallback(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  network: NetworkKey;
  code: string;
  state: string;
}): Promise<{ redirectUrl: string; popup: boolean; accountHandle: string; blogId: number } | { error: string; popup: boolean }> {
  const isPopup = params.state.startsWith('oasp');
  const isIgDirect = params.state.startsWith('oaspig_') || params.state.startsWith('oasig_');
  const stateRow = await params.repo.consumeOAuthState(params.state);
  if (!stateRow || stateRow.network !== params.network) {
    return { error: 'Invalid or expired OAuth state.', popup: isPopup };
  }

  const globalMeta = await params.repo.getGlobalMeta();
  const callbackUri = `${stateRow.redirectOrigin}/api/v2/oauth/${params.network}/callback`;
  const env = params.env;
  let accessToken = '';
  let refreshToken: string | null = null;
  let expiresInSec = 3600;
  let accountId = `${params.network}-${Date.now()}`;
  let accountHandle = `@${params.network}_connected`;
  let initialFollowers = 0;

  try {
    if (params.network === 'instagram' && isIgDirect) {
      const ig = resolveProviderCredentials('instagram', env, globalMeta);
      const tRes = await fetchWithTimeout('https://api.instagram.com/oauth/access_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: ig.clientId,
          client_secret: ig.clientSecret,
          grant_type: 'authorization_code',
          redirect_uri: callbackUri,
          code: params.code
        })
      });
      const tJson = (await tRes.json().catch(() => ({}))) as {
        access_token?: string;
        user_id?: string | number;
        error_message?: string;
      };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.error_message || 'Instagram OAuth token exchange failed.', popup: isPopup };
      }
      let rawIgToken = tJson.access_token;
      expiresInSec = 3600;
      if (tJson.user_id) accountId = String(tJson.user_id);

      // Exchange short-lived Instagram Business Login token for 60-day long-lived token
      const llRes = await fetchWithTimeout(
        `https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=${encodeURIComponent(ig.clientSecret)}&access_token=${encodeURIComponent(rawIgToken)}`
      );
      if (llRes.ok) {
        const llJson = (await llRes.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
        if (llJson.access_token) {
          rawIgToken = llJson.access_token;
          expiresInSec = llJson.expires_in || 5184000;
        }
      }

      const meRes = await fetchWithTimeout(
        `https://graph.instagram.com/v21.0/me?fields=id,user_id,username,followers_count&access_token=${encodeURIComponent(rawIgToken)}`
      );
      if (meRes.ok) {
        const mj = (await meRes.json()) as {
          id?: string;
          user_id?: string;
          username?: string;
          followers_count?: number;
        };
        if (mj.user_id || mj.id) accountId = String(mj.user_id || mj.id);
        if (mj.username) accountHandle = `@${mj.username}`;
        initialFollowers = Number(mj.followers_count || 0);
      }
      accessToken = `igdirect:${rawIgToken}`;
    } else if (
      params.network === 'instagram' ||
      params.network === 'facebook' ||
      params.network === 'metaAds'
    ) {
      const meta = resolveProviderCredentials('meta', env, globalMeta);
      const tokenUrl = new URL('https://graph.facebook.com/v20.0/oauth/access_token');
      tokenUrl.searchParams.set('client_id', meta.clientId);
      tokenUrl.searchParams.set('client_secret', meta.clientSecret);
      tokenUrl.searchParams.set('redirect_uri', callbackUri);
      tokenUrl.searchParams.set('code', params.code);
      const tRes = await fetchWithTimeout(tokenUrl.toString());
      const tJson = (await tRes.json()) as { access_token?: string; expires_in?: number; error?: { message?: string } };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.error?.message || 'Meta OAuth token exchange failed.', popup: isPopup };
      }
      accessToken = tJson.access_token;
      expiresInSec = tJson.expires_in || 5184000;

      if (params.network === 'metaAds') {
        const adRes = await fetchWithTimeout(
          `https://graph.facebook.com/v20.0/me/adaccounts?fields=id,name,account_id&access_token=${encodeURIComponent(accessToken)}`
        );
        if (adRes.ok) {
          const adJson = (await adRes.json()) as { data?: Array<{ id: string; name?: string; account_id?: string }> };
          const firstAd = adJson.data?.[0];
          if (firstAd) {
            accountId = firstAd.id;
            accountHandle = firstAd.name || firstAd.id;
          }
        }
      } else {
        const meRes = await fetchWithTimeout(
          `https://graph.facebook.com/v20.0/me/accounts?fields=id,name,fan_count,access_token,instagram_business_account{id,username,followers_count}&access_token=${encodeURIComponent(accessToken)}`
        );
        if (meRes.ok) {
          const meJson = (await meRes.json()) as {
            data?: Array<{
              id: string;
              name: string;
              fan_count?: number;
              access_token?: string;
              instagram_business_account?: { id: string; username?: string; followers_count?: number };
            }>;
          };
          const firstPage = meJson.data?.[0];
          if (params.network === 'instagram' && firstPage?.instagram_business_account) {
            accountId = firstPage.instagram_business_account.id;
            accountHandle = `@${firstPage.instagram_business_account.username || firstPage.name}`;
            initialFollowers = Number(firstPage.instagram_business_account.followers_count || 0);
            if (firstPage.access_token) accessToken = firstPage.access_token;
          } else if (firstPage) {
            accountId = firstPage.id;
            accountHandle = firstPage.name;
            initialFollowers = Number(firstPage.fan_count || 0);
            if (firstPage.access_token) accessToken = firstPage.access_token;
          }
        }
      }
    } else if (params.network === 'tiktok' || params.network === 'tiktokAds') {
      const tt = resolveProviderCredentials('tiktok', env, globalMeta);
      const tRes = await fetchWithTimeout('https://open.tiktokapis.com/v2/oauth/token/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_key: tt.clientId,
          client_secret: tt.clientSecret,
          code: params.code,
          grant_type: 'authorization_code',
          redirect_uri: callbackUri
        })
      });
      const tJson = (await tRes.json()) as { access_token?: string; refresh_token?: string; open_id?: string; expires_in?: number };
      if (!tRes.ok || !tJson.access_token) return { error: 'TikTok token exchange failed.', popup: isPopup };
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 86400;
      accountId = tJson.open_id || accountId;

      const uRes = await fetchWithTimeout('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,follower_count', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (uRes.ok) {
        const uJson = (await uRes.json()) as { data?: { user?: { display_name?: string; follower_count?: number } } };
        if (uJson.data?.user?.display_name) accountHandle = `@${uJson.data.user.display_name}`;
        initialFollowers = Number(uJson.data?.user?.follower_count || 0);
      }
    } else if (params.network === 'youtube' || params.network === 'gmb' || params.network === 'googleAds') {
      const gg = resolveProviderCredentials('google', env, globalMeta);
      const tRes = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: params.code,
          client_id: gg.clientId,
          client_secret: gg.clientSecret,
          redirect_uri: callbackUri,
          grant_type: 'authorization_code'
        })
      });
      const tJson = (await tRes.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (!tRes.ok || !tJson.access_token) return { error: 'Google OAuth token exchange failed.', popup: isPopup };
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 3600;

      if (params.network === 'youtube') {
        const chRes = await fetchWithTimeout('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true', {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        if (chRes.ok) {
          const chJson = (await chRes.json()) as {
            items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string }; statistics?: { subscriberCount?: string } }>;
          };
          const ch = chJson.items?.[0];
          if (ch) {
            accountId = ch.id;
            accountHandle = ch.snippet?.customUrl || ch.snippet?.title || accountHandle;
            initialFollowers = Number(ch.statistics?.subscriberCount || 0);
          }
        }
      } else {
        const uiRes = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        if (uiRes.ok) {
          const ui = (await uiRes.json()) as { sub?: string; email?: string; name?: string };
          if (ui.sub) accountId = ui.sub;
          if (ui.email || ui.name) accountHandle = ui.email || ui.name || accountHandle;
        }
      }
    } else if (params.network === 'twitter') {
      const tw = resolveProviderCredentials('twitter', env, globalMeta);
      const basic = btoa(`${tw.clientId}:${tw.clientSecret}`);
      const tRes = await fetchWithTimeout('https://api.twitter.com/2/oauth2/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          code: params.code,
          grant_type: 'authorization_code',
          redirect_uri: callbackUri,
          code_verifier: stateRow.codeVerifier || ''
        })
      });
      const tJson = (await tRes.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (!tRes.ok || !tJson.access_token) return { error: 'X OAuth2 token exchange failed.', popup: isPopup };
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 7200;

      const meRes = await fetchWithTimeout('https://api.twitter.com/2/users/me?user.fields=public_metrics', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (meRes.ok) {
        const meJson = (await meRes.json()) as {
          data?: { id: string; username: string; public_metrics?: { followers_count?: number } };
        };
        if (meJson.data) {
          accountId = meJson.data.id;
          accountHandle = `@${meJson.data.username}`;
          initialFollowers = Number(meJson.data.public_metrics?.followers_count || 0);
        }
      }
    } else if (params.network === 'linkedin') {
      const li = resolveProviderCredentials('linkedin', env, globalMeta);
      const tRes = await fetchWithTimeout('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: params.code,
          redirect_uri: callbackUri,
          client_id: li.clientId,
          client_secret: li.clientSecret
        })
      });
      const tJson = (await tRes.json()) as { access_token?: string; expires_in?: number };
      if (!tRes.ok || !tJson.access_token) return { error: 'LinkedIn OAuth token exchange failed.', popup: isPopup };
      accessToken = tJson.access_token;
      expiresInSec = tJson.expires_in || 5184000;

      const uRes = await fetchWithTimeout('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (uRes.ok) {
        const uJson = (await uRes.json()) as { sub?: string; name?: string };
        if (uJson.sub) accountId = uJson.sub;
        if (uJson.name) accountHandle = uJson.name;
      }
    } else if (params.network === 'threads') {
      const th = resolveProviderCredentials('threads', env, globalMeta);
      const tRes = await fetchWithTimeout('https://graph.threads.net/oauth/access_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: th.clientId,
          client_secret: th.clientSecret,
          grant_type: 'authorization_code',
          redirect_uri: callbackUri,
          code: params.code
        })
      });
      const tJson = (await tRes.json().catch(() => ({}))) as { access_token?: string; user_id?: string; error_message?: string };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.error_message || 'Threads OAuth token exchange failed.', popup: isPopup };
      }
      accessToken = tJson.access_token;
      expiresInSec = 3600;
      if (tJson.user_id) accountId = String(tJson.user_id);

      // Exchange short-lived Threads token for 60-day long-lived token
      const llRes = await fetchWithTimeout(
        `https://graph.threads.net/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(th.clientSecret)}&access_token=${encodeURIComponent(accessToken)}`
      );
      if (llRes.ok) {
        const llJson = (await llRes.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
        if (llJson.access_token) {
          accessToken = llJson.access_token;
          expiresInSec = llJson.expires_in || 5184000;
        }
      }

      const meRes = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me?fields=id,username&access_token=${encodeURIComponent(accessToken)}`
      );
      if (meRes.ok) {
        const meJson = (await meRes.json()) as { id?: string; username?: string };
        if (meJson.id) accountId = meJson.id;
        if (meJson.username) accountHandle = `@${meJson.username}`;
      }
    } else if (params.network === 'pinterest') {
      const pi = resolveProviderCredentials('pinterest', env, globalMeta);
      const basic = btoa(`${pi.clientId}:${pi.clientSecret}`);
      const tRes = await fetchWithTimeout('https://api.pinterest.com/v5/oauth/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: params.code,
          redirect_uri: callbackUri
        })
      });
      const tJson = (await tRes.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        message?: string;
      };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.message || 'Pinterest OAuth token exchange failed.', popup: isPopup };
      }
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 2592000;

      const uRes = await fetchWithTimeout('https://api.pinterest.com/v5/user_account', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (uRes.ok) {
        const uj = (await uRes.json()) as { username?: string; follower_count?: number };
        if (uj.username) {
          accountId = uj.username;
          accountHandle = `@${uj.username}`;
        }
        initialFollowers = Number(uj.follower_count || 0);
      }
    } else if (params.network === 'twitch') {
      const tv = resolveProviderCredentials('twitch', env, globalMeta);
      const tRes = await fetchWithTimeout('https://id.twitch.tv/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: tv.clientId,
          client_secret: tv.clientSecret,
          code: params.code,
          grant_type: 'authorization_code',
          redirect_uri: callbackUri
        })
      });
      const tJson = (await tRes.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        message?: string;
      };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.message || 'Twitch OAuth token exchange failed.', popup: isPopup };
      }
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 14400;

      const uRes = await fetchWithTimeout('https://api.twitch.tv/helix/users', {
        headers: {
          'Client-Id': tv.clientId,
          Authorization: `Bearer ${accessToken}`
        }
      });
      if (uRes.ok) {
        const uj = (await uRes.json()) as { data?: Array<{ id: string; login: string }> };
        if (uj.data?.[0]) {
          accountId = uj.data[0].id;
          accountHandle = `@${uj.data[0].login}`;
        }
      }
    }
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'OAuth provider communication failed.',
      popup: isPopup
    };
  }

  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();

  const savedCred: OAuthCredentialRow = {
    blogId: stateRow.blogId,
    userId: stateRow.userId,
    network: params.network,
    accessToken,
    refreshToken,
    expiresAt,
    accountId,
    accountHandle,
    updatedAt: nowIso
  };
  await params.repo.saveOAuthCredential(savedCred);

  await runAtomicUserMutation(params.repo, stateRow.userId, async (user) => {
    const brand = user.workspace.brands.find((b) => b.blogId === stateRow.blogId);
    if (!brand || !brand.connections[params.network]) {
      return { save: false, value: null };
    }
    brand.connections[params.network].connected = true;
    brand.connections[params.network].verified = true;
    brand.connections[params.network].authMode = 'oauth';
    brand.connections[params.network].accountId = accountId;
    brand.connections[params.network].accountHandle = accountHandle;
    brand.connections[params.network].lastSync = nowIso;
    recordInitialMetricSnapshot(user.workspace, brand, params.network, initialFollowers);
    await syncSingleChannel({
      repo: params.repo,
      env,
      workspace: user.workspace,
      brand,
      network: params.network,
      cred: savedCred
    });
    return { save: true, value: true };
  });

  return {
    redirectUrl: `${stateRow.redirectOrigin}/brands/connections?blogId=${stateRow.blogId}&oauth=connected&network=${params.network}`,
    popup: isPopup,
    accountHandle,
    blogId: stateRow.blogId
  };
}

export async function verifyAndConnectRealChannel(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  userId: number;
  workspace: BeeloftDatabase;
  brand: Brand;
  network: NetworkKey;
  handle?: string;
  accessToken?: string;
  accountId?: string;
}): Promise<{ ok: true; accountId: string; accountHandle: string; detail: string } | { ok: false; error: string }> {
  const { network, brand, workspace, repo, env, userId } = params;
  const rawToken = (params.accessToken || '').trim();
  const rawHandle = (params.handle || '').trim();
  const rawAccountId = (params.accountId || '').trim();
  const nowIso = new Date().toISOString();

  let verifiedAccountId = rawAccountId;
  let verifiedHandle = rawHandle;
  let storedToken = rawToken;
  let storedRefresh: string | null = null;
  let authMode: Brand['connections'][NetworkKey]['authMode'] = 'token';
  let initialFollowers = 0;

  try {
    if (network === 'bluesky') {
      const actor = rawHandle.replace(/^@/, '').trim();
      if (!actor) {
        return { ok: false, error: 'Enter your real Bluesky handle (for example: yourname.bsky.social).' };
      }
      if (rawToken) {
        // Real AT Protocol session authentication using Bluesky App Password
        const sessRes = await fetchWithTimeout('https://bsky.social/xrpc/com.atproto.server.createSession', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: actor, password: rawToken })
        });
        const sessJson = (await sessRes.json().catch(() => ({}))) as {
          did?: string;
          handle?: string;
          accessJwt?: string;
          refreshJwt?: string;
          message?: string;
        };
        if (!sessRes.ok || !sessJson.accessJwt || !sessJson.did) {
          return {
            ok: false,
            error: sessJson.message || `Bluesky authentication rejected (HTTP ${sessRes.status}). Check your handle and App Password.`
          };
        }
        verifiedAccountId = sessJson.did;
        verifiedHandle = `@${sessJson.handle || actor}`;
        storedToken = sessJson.accessJwt;
        storedRefresh = sessJson.refreshJwt || null;
        authMode = 'app_password';
      } else {
        // Real public Bluesky profile verification (read-only live analytics)
        const profRes = await fetchWithTimeout(
          `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`
        );
        const profJson = (await profRes.json().catch(() => ({}))) as {
          did?: string;
          handle?: string;
          followersCount?: number;
          message?: string;
        };
        if (!profRes.ok || !profJson.did) {
          return {
            ok: false,
            error: profJson.message || `Bluesky account "${actor}" was not found on public.api.bsky.app.`
          };
        }
        verifiedAccountId = profJson.did;
        verifiedHandle = `@${profJson.handle || actor}`;
        storedToken = `public:${profJson.did}`;
        authMode = 'public_handle';
        initialFollowers = Number(profJson.followersCount || 0);
      }
    } else if (network === 'youtube') {
      const apiKey = rawToken.startsWith('AIza') ? rawToken : (!rawToken && env?.YOUTUBE_API_KEY ? env.YOUTUBE_API_KEY : '');
      if (apiKey) {
        const cleanHandle = rawHandle.replace(/^@/, '').trim();
        const isChannelId = /^UC[\w-]{20,}$/.test(rawAccountId || cleanHandle);
        const query = isChannelId
          ? `id=${encodeURIComponent(rawAccountId || cleanHandle)}`
          : cleanHandle
            ? `forHandle=${encodeURIComponent(cleanHandle)}`
            : '';
        if (!query) {
          return { ok: false, error: 'Enter your real YouTube @handle or Channel ID (UC...) alongside your YouTube Data API v3 Key.' };
        }
        const chRes = await fetchWithTimeout(
          `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&${query}&key=${encodeURIComponent(apiKey)}`
        );
        const chJson = (await chRes.json().catch(() => ({}))) as {
          items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string }; statistics?: { subscriberCount?: string } }>;
          error?: { message?: string };
        };
        if (!chRes.ok) {
          return { ok: false, error: chJson.error?.message || `YouTube Data API rejected the key (HTTP ${chRes.status}).` };
        }
        const ch = chJson.items?.[0];
        if (!ch) {
          return { ok: false, error: `YouTube channel "${rawHandle || rawAccountId}" was not found.` };
        }
        verifiedAccountId = ch.id;
        verifiedHandle = ch.snippet?.customUrl || ch.snippet?.title || rawHandle;
        storedToken = `apikey:${apiKey}`;
        authMode = 'api_key';
        initialFollowers = Number(ch.statistics?.subscriberCount || 0);
      } else if (rawToken) {
        const chRes = await fetchWithTimeout('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true', {
          headers: { Authorization: `Bearer ${rawToken}` }
        });
        const chJson = (await chRes.json().catch(() => ({}))) as {
          items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string }; statistics?: { subscriberCount?: string } }>;
          error?: { message?: string };
        };
        if (!chRes.ok || !chJson.items?.[0]) {
          return {
            ok: false,
            error: chJson.error?.message || `Google OAuth token verification failed for YouTube (HTTP ${chRes.status}).`
          };
        }
        const ch = chJson.items[0];
        verifiedAccountId = ch.id;
        verifiedHandle = ch.snippet?.customUrl || ch.snippet?.title || rawHandle;
        storedToken = rawToken;
        authMode = 'token';
        initialFollowers = Number(ch.statistics?.subscriberCount || 0);
      } else {
        return {
          ok: false,
          error: 'Real YouTube connection requires Google OAuth2 sign-in OR a YouTube Data API v3 Key (AIza...) with your real @channel handle.'
        };
      }
    } else if (network === 'instagram') {
      if (!rawToken) {
        return {
          ok: false,
          error: 'Real Instagram connection requires Meta OAuth2 sign-in or a valid Meta Graph API Access Token.'
        };
      }
      if (rawAccountId) {
        const r = await fetchWithTimeout(
          `https://graph.facebook.com/v20.0/${encodeURIComponent(rawAccountId)}?fields=id,username,followers_count&access_token=${encodeURIComponent(rawToken)}`
        );
        const j = (await r.json().catch(() => ({}))) as { id?: string; username?: string; followers_count?: number; error?: { message?: string } };
        if (!r.ok || !j.id) {
          return { ok: false, error: j.error?.message || `Instagram Graph API rejected token/ID (HTTP ${r.status}).` };
        }
        verifiedAccountId = j.id;
        verifiedHandle = j.username ? `@${j.username}` : rawHandle || j.id;
        initialFollowers = Number(j.followers_count || 0);
      } else {
        const r = await fetchWithTimeout(
          `https://graph.facebook.com/v20.0/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,followers_count}&access_token=${encodeURIComponent(rawToken)}`
        );
        const j = (await r.json().catch(() => ({}))) as {
          data?: Array<{
            id: string;
            name: string;
            access_token?: string;
            instagram_business_account?: { id: string; username?: string; followers_count?: number };
          }>;
          error?: { message?: string };
        };
        if (!r.ok) {
          return { ok: false, error: j.error?.message || `Meta Graph API rejected the access token (HTTP ${r.status}).` };
        }
        const match = j.data?.find((p) => p.instagram_business_account);
        if (!match?.instagram_business_account) {
          return {
            ok: false,
            error: 'Token is valid, but no Instagram Business/Creator account is linked to your Facebook Pages. Link it in Meta Business Suite or enter the IG User ID.'
          };
        }
        verifiedAccountId = match.instagram_business_account.id;
        verifiedHandle = `@${match.instagram_business_account.username || match.name}`;
        initialFollowers = Number(match.instagram_business_account.followers_count || 0);
        if (match.access_token) storedToken = match.access_token;
      }
    } else if (network === 'facebook') {
      if (!rawToken) {
        return { ok: false, error: 'Real Facebook Page connection requires Meta OAuth2 or a valid Page/User Access Token.' };
      }
      if (rawAccountId) {
        const r = await fetchWithTimeout(
          `https://graph.facebook.com/v20.0/${encodeURIComponent(rawAccountId)}?fields=id,name,fan_count&access_token=${encodeURIComponent(rawToken)}`
        );
        const j = (await r.json().catch(() => ({}))) as { id?: string; name?: string; fan_count?: number; error?: { message?: string } };
        if (!r.ok || !j.id) {
          return { ok: false, error: j.error?.message || `Facebook Graph API rejected token/Page ID (HTTP ${r.status}).` };
        }
        verifiedAccountId = j.id;
        verifiedHandle = j.name || rawHandle || j.id;
        initialFollowers = Number(j.fan_count || 0);
      } else {
        const r = await fetchWithTimeout(
          `https://graph.facebook.com/v20.0/me/accounts?fields=id,name,fan_count,access_token&access_token=${encodeURIComponent(rawToken)}`
        );
        const j = (await r.json().catch(() => ({}))) as {
          data?: Array<{ id: string; name: string; fan_count?: number; access_token?: string }>;
          error?: { message?: string };
        };
        if (!r.ok) {
          return { ok: false, error: j.error?.message || `Facebook Graph API rejected the access token (HTTP ${r.status}).` };
        }
        const firstPage = j.data?.[0];
        if (!firstPage) {
          return { ok: false, error: 'No Facebook Pages found on this token. Grant pages_show_list or pass your Page ID.' };
        }
        verifiedAccountId = firstPage.id;
        verifiedHandle = firstPage.name;
        initialFollowers = Number(firstPage.fan_count || 0);
        if (firstPage.access_token) storedToken = firstPage.access_token;
      }
    } else if (network === 'metaAds') {
      if (!rawToken) {
        return { ok: false, error: 'Real Meta Ads connection requires Meta OAuth2 or a Meta Marketing API Access Token (ads_read).' };
      }
      const url = rawAccountId
        ? `https://graph.facebook.com/v20.0/${encodeURIComponent(rawAccountId.startsWith('act_') ? rawAccountId : `act_${rawAccountId}`)}?fields=id,name,account_id&access_token=${encodeURIComponent(rawToken)}`
        : `https://graph.facebook.com/v20.0/me/adaccounts?fields=id,name,account_id&access_token=${encodeURIComponent(rawToken)}`;
      const r = await fetchWithTimeout(url);
      const j = (await r.json().catch(() => ({}))) as {
        id?: string;
        name?: string;
        data?: Array<{ id: string; name?: string }>;
        error?: { message?: string };
      };
      if (!r.ok) {
        return { ok: false, error: j.error?.message || `Meta Marketing API rejected the access token (HTTP ${r.status}).` };
      }
      const adAcc = j.id ? { id: j.id, name: j.name } : j.data?.[0];
      if (!adAcc?.id) {
        return { ok: false, error: 'No Meta Ad Accounts found on this token.' };
      }
      verifiedAccountId = adAcc.id;
      verifiedHandle = adAcc.name || adAcc.id;
    } else if (network === 'threads') {
      if (!rawToken) {
        return { ok: false, error: 'Real Threads connection requires Meta OAuth2 or a Threads API Access Token.' };
      }
      const r = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me?fields=id,username&access_token=${encodeURIComponent(rawToken)}`
      );
      const j = (await r.json().catch(() => ({}))) as { id?: string; username?: string; error?: { message?: string } };
      if (!r.ok || !j.id) {
        return { ok: false, error: j.error?.message || `Threads API rejected the token (HTTP ${r.status}).` };
      }
      verifiedAccountId = j.id;
      verifiedHandle = j.username ? `@${j.username}` : rawHandle || j.id;
    } else if (network === 'tiktok' || network === 'tiktokAds') {
      if (!rawToken) {
        return { ok: false, error: 'Real TikTok connection requires TikTok OAuth2 or a valid TikTok API Access Token.' };
      }
      const r = await fetchWithTimeout('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,follower_count', {
        headers: { Authorization: `Bearer ${rawToken}` }
      });
      const j = (await r.json().catch(() => ({}))) as {
        data?: { user?: { open_id?: string; display_name?: string; follower_count?: number } };
        error?: { message?: string };
      };
      if (!r.ok || !j.data?.user?.open_id) {
        return { ok: false, error: j.error?.message || `TikTok API rejected the access token (HTTP ${r.status}).` };
      }
      verifiedAccountId = j.data.user.open_id;
      verifiedHandle = j.data.user.display_name ? `@${j.data.user.display_name}` : rawHandle || verifiedAccountId;
      initialFollowers = Number(j.data.user.follower_count || 0);
    } else if (network === 'twitter') {
      if (!rawToken) {
        return { ok: false, error: 'Real X (Twitter) connection requires X OAuth2 or a valid X API v2 Bearer/User Token.' };
      }
      const meRes = await fetchWithTimeout('https://api.twitter.com/2/users/me?user.fields=public_metrics', {
        headers: { Authorization: `Bearer ${rawToken}` }
      });
      if (meRes.ok) {
        const j = (await meRes.json()) as {
          data?: { id: string; username: string; public_metrics?: { followers_count?: number } };
        };
        if (j.data) {
          verifiedAccountId = j.data.id;
          verifiedHandle = `@${j.data.username}`;
          initialFollowers = Number(j.data.public_metrics?.followers_count || 0);
        }
      } else {
        const cleanUser = rawHandle.replace(/^@/, '').trim();
        if (!cleanUser) {
          return { ok: false, error: `X API rejected token (HTTP ${meRes.status}). Provide your @username when using an App Bearer Token.` };
        }
        const byRes = await fetchWithTimeout(
          `https://api.twitter.com/2/users/by/username/${encodeURIComponent(cleanUser)}?user.fields=public_metrics`,
          { headers: { Authorization: `Bearer ${rawToken}` } }
        );
        const bj = (await byRes.json().catch(() => ({}))) as {
          data?: { id: string; username: string; public_metrics?: { followers_count?: number } };
          detail?: string;
        };
        if (!byRes.ok || !bj.data) {
          return { ok: false, error: bj.detail || `X API could not verify @${cleanUser} (HTTP ${byRes.status}).` };
        }
        verifiedAccountId = bj.data.id;
        verifiedHandle = `@${bj.data.username}`;
        initialFollowers = Number(bj.data.public_metrics?.followers_count || 0);
      }
    } else if (network === 'linkedin') {
      if (!rawToken) {
        return { ok: false, error: 'Real LinkedIn connection requires LinkedIn OAuth2 or a valid LinkedIn Access Token.' };
      }
      const r = await fetchWithTimeout('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${rawToken}` }
      });
      const j = (await r.json().catch(() => ({}))) as { sub?: string; name?: string; message?: string };
      if (!r.ok || !j.sub) {
        return { ok: false, error: j.message || `LinkedIn API rejected the access token (HTTP ${r.status}).` };
      }
      verifiedAccountId = rawAccountId || j.sub;
      verifiedHandle = j.name || rawHandle || j.sub;
    } else if (network === 'pinterest') {
      if (!rawToken) {
        return { ok: false, error: 'Real Pinterest connection requires a Pinterest v5 Access Token.' };
      }
      const r = await fetchWithTimeout('https://api.pinterest.com/v5/user_account', {
        headers: { Authorization: `Bearer ${rawToken}` }
      });
      const j = (await r.json().catch(() => ({}))) as { username?: string; follower_count?: number; message?: string };
      if (!r.ok || !j.username) {
        return { ok: false, error: j.message || `Pinterest API rejected the access token (HTTP ${r.status}).` };
      }
      verifiedAccountId = j.username;
      verifiedHandle = `@${j.username}`;
      initialFollowers = Number(j.follower_count || 0);
    } else if (network === 'twitch') {
      if (!rawToken || !rawToken.includes(':')) {
        return { ok: false, error: 'Real Twitch connection requires credentials formatted as clientId:accessToken.' };
      }
      const [clientId, accessToken] = rawToken.split(':', 2);
      const r = await fetchWithTimeout('https://api.twitch.tv/helix/users', {
        headers: {
          'Client-Id': clientId.trim(),
          Authorization: `Bearer ${accessToken.trim()}`
        }
      });
      const j = (await r.json().catch(() => ({}))) as {
        data?: Array<{ id: string; login: string; display_name: string }>;
        message?: string;
      };
      if (!r.ok || !j.data?.[0]) {
        return { ok: false, error: j.message || `Twitch Helix API rejected credentials (HTTP ${r.status}).` };
      }
      verifiedAccountId = j.data[0].id;
      verifiedHandle = `@${j.data[0].login}`;
    } else if (network === 'gmb' || network === 'googleAds') {
      if (!rawToken) {
        return { ok: false, error: `Real ${network} connection requires Google OAuth2 or a valid Google Access Token.` };
      }
      const r = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${rawToken}` }
      });
      const j = (await r.json().catch(() => ({}))) as { sub?: string; email?: string; name?: string };
      if (!r.ok || !j.sub) {
        return { ok: false, error: `Google rejected the access token for ${network} (HTTP ${r.status}).` };
      }
      verifiedAccountId = rawAccountId || j.sub;
      verifiedHandle = j.email || j.name || rawHandle || j.sub;
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : `Unable to verify ${network} account against upstream API.`
    };
  }

  const cred: OAuthCredentialRow = {
    blogId: brand.blogId,
    userId,
    network,
    accessToken: storedToken,
    refreshToken: storedRefresh,
    expiresAt: null,
    accountId: verifiedAccountId,
    accountHandle: verifiedHandle,
    updatedAt: nowIso
  };
  await repo.saveOAuthCredential(cred);

  const conn = brand.connections[network];
  conn.connected = true;
  conn.verified = true;
  conn.authMode = authMode;
  conn.accountId = verifiedAccountId;
  conn.accountHandle = verifiedHandle;
  conn.lastSync = nowIso;

  recordInitialMetricSnapshot(workspace, brand, network, initialFollowers);
  const syncDetail = await syncSingleChannel({
    repo,
    env,
    workspace,
    brand,
    network,
    cred
  });

  return {
    ok: true,
    accountId: verifiedAccountId,
    accountHandle: verifiedHandle,
    detail: syncDetail || `Verified ${verifiedHandle}`
  };
}

export async function ensureFreshOAuthCredential(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  cred: OAuthCredentialRow;
}): Promise<OAuthCredentialRow> {
  const { cred, env, repo } = params;
  if (!cred.refreshToken || !cred.expiresAt) return cred;
  const expiresMs = Date.parse(cred.expiresAt);
  if (Number.isFinite(expiresMs) && expiresMs - Date.now() > 5 * 60 * 1000) {
    return cred;
  }

  try {
    const globalMeta = await repo.getGlobalMeta();
    let nextAccess = '';
    let nextRefresh = cred.refreshToken;
    let expiresInSec = 3600;

    if (cred.network === 'youtube' || cred.network === 'gmb' || cred.network === 'googleAds') {
      const gg = resolveProviderCredentials('google', env, globalMeta);
      if (gg.clientId && gg.clientSecret) {
        const res = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: gg.clientId,
            client_secret: gg.clientSecret,
            refresh_token: cred.refreshToken,
            grant_type: 'refresh_token'
          })
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; expires_in?: number };
          if (j.access_token) {
            nextAccess = j.access_token;
            expiresInSec = j.expires_in || 3600;
          }
        }
      }
    } else if (cred.network === 'twitter') {
      const tw = resolveProviderCredentials('twitter', env, globalMeta);
      if (tw.clientId && tw.clientSecret) {
        const basic = btoa(`${tw.clientId}:${tw.clientSecret}`);
        const res = await fetchWithTimeout('https://api.twitter.com/2/oauth2/token', {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basic}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: new URLSearchParams({
            refresh_token: cred.refreshToken,
            grant_type: 'refresh_token'
          })
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
          if (j.access_token) {
            nextAccess = j.access_token;
            if (j.refresh_token) nextRefresh = j.refresh_token;
            expiresInSec = j.expires_in || 7200;
          }
        }
      }
    } else if (cred.network === 'tiktok' || cred.network === 'tiktokAds') {
      const tt = resolveProviderCredentials('tiktok', env, globalMeta);
      if (tt.clientId && tt.clientSecret) {
        const res = await fetchWithTimeout('https://open.tiktokapis.com/v2/oauth/token/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_key: tt.clientId,
            client_secret: tt.clientSecret,
            refresh_token: cred.refreshToken,
            grant_type: 'refresh_token'
          })
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
          if (j.access_token) {
            nextAccess = j.access_token;
            if (j.refresh_token) nextRefresh = j.refresh_token;
            expiresInSec = j.expires_in || 86400;
          }
        }
      }
    } else if (cred.network === 'pinterest') {
      const pi = resolveProviderCredentials('pinterest', env, globalMeta);
      if (pi.clientId && pi.clientSecret) {
        const basic = btoa(`${pi.clientId}:${pi.clientSecret}`);
        const res = await fetchWithTimeout('https://api.pinterest.com/v5/oauth/token', {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basic}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: cred.refreshToken
          })
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
          if (j.access_token) {
            nextAccess = j.access_token;
            if (j.refresh_token) nextRefresh = j.refresh_token;
            expiresInSec = j.expires_in || 2592000;
          }
        }
      }
    } else if (cred.network === 'twitch') {
      const tv = resolveProviderCredentials('twitch', env, globalMeta);
      if (tv.clientId && tv.clientSecret) {
        const res = await fetchWithTimeout('https://id.twitch.tv/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: tv.clientId,
            client_secret: tv.clientSecret,
            grant_type: 'refresh_token',
            refresh_token: cred.refreshToken
          })
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
          if (j.access_token) {
            nextAccess = j.access_token;
            if (j.refresh_token) nextRefresh = j.refresh_token;
            expiresInSec = j.expires_in || 14400;
          }
        }
      }
    } else if (cred.network === 'bluesky' && cred.refreshToken) {
      const res = await fetchWithTimeout('https://bsky.social/xrpc/com.atproto.server.refreshSession', {
        method: 'POST',
        headers: { Authorization: `Bearer ${cred.refreshToken}` }
      });
      if (res.ok) {
        const j = (await res.json()) as { accessJwt?: string; refreshJwt?: string };
        if (j.accessJwt) {
          nextAccess = j.accessJwt;
          if (j.refreshJwt) nextRefresh = j.refreshJwt;
          expiresInSec = 7200;
        }
      }
    }

    if (nextAccess) {
      const updated: OAuthCredentialRow = {
        ...cred,
        accessToken: nextAccess,
        refreshToken: nextRefresh,
        expiresAt: new Date(Date.now() + expiresInSec * 1000).toISOString(),
        updatedAt: new Date().toISOString()
      };
      await repo.saveOAuthCredential(updated);
      return updated;
    }
  } catch {
    // Retain existing credential on transient upstream error
  }

  return cred;
}

async function syncSingleChannel(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  workspace: BeeloftDatabase;
  brand: Brand;
  network: NetworkKey;
  cred: OAuthCredentialRow;
}): Promise<string | null> {
  const { workspace, brand, network } = params;
  const cred = await ensureFreshOAuthCredential({
    repo: params.repo,
    env: params.env,
    cred: params.cred
  });
  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  try {
    if (network === 'instagram' && (cred.accessToken.startsWith('igdirect:') || cred.accountId)) {
      const { rawToken, graphBase, targetNode } = resolveInstagramGraphContext(cred);

      const profRes = await fetchWithTimeout(
        `${graphBase}/${targetNode}?fields=followers_count,username&access_token=${encodeURIComponent(rawToken)}`
      );
      let followers = 0;
      if (profRes.ok) {
        const pj = (await profRes.json()) as { followers_count?: number; username?: string };
        followers = Number(pj.followers_count || 0);
        if (pj.username) brand.connections.instagram.accountHandle = `@${pj.username}`;
      } else {
        return null;
      }

      // Real 28-day daily insights (impressions & reach)
      const untilSec = Math.floor(Date.now() / 1000);
      const sinceSec = untilSec - 28 * 86400;
      const insRes = await fetchWithTimeout(
        `${graphBase}/${targetNode}/insights?metric=impressions,reach&period=day&since=${sinceSec}&until=${untilSec}&access_token=${encodeURIComponent(rawToken)}`
      );
      if (insRes.ok) {
        const ij = (await insRes.json()) as {
          data?: Array<{ name: string; values?: Array<{ value: number; end_time: string }> }>;
        };
        const daily = new Map<string, { impressions: number; reach: number }>();
        for (const metric of ij.data ?? []) {
          for (const v of metric.values ?? []) {
            const d = (v.end_time || today).slice(0, 10);
            const cur = daily.get(d) ?? { impressions: 0, reach: 0 };
            if (metric.name === 'impressions') cur.impressions = Number(v.value || 0);
            if (metric.name === 'reach') cur.reach = Number(v.value || 0);
            daily.set(d, cur);
          }
        }
        for (const [d, vals] of daily.entries()) {
          upsertDailyPoint(workspace, brand.blogId, 'instagram', d, {
            impressions: vals.impressions,
            reach: vals.reach,
            followers
          });
        }
      }

      // Real recent media posts
      let postCount = 0;
      const mediaRes = await fetchWithTimeout(
        `${graphBase}/${targetNode}/media?fields=id,caption,media_type,timestamp,like_count,comments_count&limit=15&access_token=${encodeURIComponent(rawToken)}`
      );
      if (mediaRes.ok) {
        const mj = (await mediaRes.json()) as {
          data?: Array<{
            id: string;
            caption?: string;
            media_type?: string;
            timestamp?: string;
            like_count?: number;
            comments_count?: number;
          }>;
        };
        let totalInter = 0;
        const posts: EvolutionPostRow[] = (mj.data ?? []).map((m) => {
          const likes = Number(m.like_count || 0);
          const comments = Number(m.comments_count || 0);
          const inter = likes + comments;
          totalInter += inter;
          const eng = followers > 0 ? Number(((inter / followers) * 100).toFixed(2)) : 0;
          return {
            id: `ext-ig-${m.id}`,
            blogId: brand.blogId,
            network: 'instagram',
            title: (m.caption || 'Instagram post').slice(0, 96),
            publishedAt: (m.timestamp || nowIso).slice(0, 10),
            format: m.media_type || 'Post',
            impressions: inter,
            reach: inter,
            engagementRate: eng,
            clicks: 0
          };
        });
        postCount = posts.length;
        upsertTopPosts(workspace, posts);
        upsertDailyPoint(workspace, brand.blogId, 'instagram', today, {
          followers,
          interactions: totalInter
        });
      } else {
        upsertDailyPoint(workspace, brand.blogId, 'instagram', today, { followers });
      }
      return `${followers.toLocaleString()} followers, ${postCount} posts`;
    }

    if (network === 'facebook' && cred.accountId) {
      const profRes = await fetchWithTimeout(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(cred.accountId)}?fields=fan_count,name&access_token=${encodeURIComponent(cred.accessToken)}`
      );
      if (!profRes.ok) return null;
      const pj = (await profRes.json()) as { fan_count?: number; name?: string };
      const followers = Number(pj.fan_count || 0);

      const insRes = await fetchWithTimeout(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(cred.accountId)}/insights?metric=page_impressions,page_impressions_unique,page_post_engagements&period=day&access_token=${encodeURIComponent(cred.accessToken)}`
      );
      if (insRes.ok) {
        const ij = (await insRes.json()) as {
          data?: Array<{ name: string; values?: Array<{ value: number; end_time: string }> }>;
        };
        const daily = new Map<string, { impressions: number; reach: number; interactions: number }>();
        for (const metric of ij.data ?? []) {
          for (const v of metric.values ?? []) {
            const d = (v.end_time || today).slice(0, 10);
            const cur = daily.get(d) ?? { impressions: 0, reach: 0, interactions: 0 };
            if (metric.name === 'page_impressions') cur.impressions = Number(v.value || 0);
            if (metric.name === 'page_impressions_unique') cur.reach = Number(v.value || 0);
            if (metric.name === 'page_post_engagements') cur.interactions = Number(v.value || 0);
            daily.set(d, cur);
          }
        }
        for (const [d, vals] of daily.entries()) {
          upsertDailyPoint(workspace, brand.blogId, 'facebook', d, { ...vals, followers });
        }
      } else {
        upsertDailyPoint(workspace, brand.blogId, 'facebook', today, { followers });
      }

      const postsRes = await fetchWithTimeout(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(cred.accountId)}/posts?fields=id,message,created_time,shares&limit=10&access_token=${encodeURIComponent(cred.accessToken)}`
      );
      if (postsRes.ok) {
        const poJson = (await postsRes.json()) as {
          data?: Array<{ id: string; message?: string; created_time?: string; shares?: { count?: number } }>;
        };
        const rows: EvolutionPostRow[] = (poJson.data ?? []).map((p) => ({
          id: `ext-fb-${p.id}`,
          blogId: brand.blogId,
          network: 'facebook',
          title: (p.message || 'Facebook Page post').slice(0, 96),
          publishedAt: (p.created_time || nowIso).slice(0, 10),
          format: 'Post',
          impressions: Number(p.shares?.count || 0),
          reach: Number(p.shares?.count || 0),
          engagementRate: 0,
          clicks: 0
        }));
        upsertTopPosts(workspace, rows);
      }
      return `${followers.toLocaleString()} fans synced`;
    }

    if (network === 'metaAds' && cred.accountId) {
      const insRes = await fetchWithTimeout(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(cred.accountId)}/insights?fields=impressions,reach,clicks,spend&time_increment=1&date_preset=last_30d&access_token=${encodeURIComponent(cred.accessToken)}`
      );
      if (!insRes.ok) return null;
      const ij = (await insRes.json()) as {
        data?: Array<{ date_start: string; impressions?: string; reach?: string; clicks?: string; spend?: string }>;
      };
      let totalImpr = 0;
      for (const row of ij.data ?? []) {
        const impr = Number(row.impressions || 0);
        const reach = Number(row.reach || 0);
        const clicks = Number(row.clicks || 0);
        totalImpr += impr;
        upsertDailyPoint(workspace, brand.blogId, 'metaAds', row.date_start.slice(0, 10), {
          impressions: impr,
          reach,
          clicks,
          interactions: clicks
        });
      }

      const campRes = await fetchWithTimeout(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(cred.accountId)}/campaigns?fields=id,name,status,objective,daily_budget,insights.date_preset(last_30d){impressions,clicks,spend}&limit=20&access_token=${encodeURIComponent(cred.accessToken)}`
      );
      if (campRes.ok) {
        const cj = (await campRes.json()) as {
          data?: Array<{
            id: string;
            name: string;
            status?: string;
            objective?: string;
            daily_budget?: string;
            insights?: { data?: Array<{ impressions?: string; clicks?: string; spend?: string }> };
          }>;
        };
        for (const c of cj.data ?? []) {
          const stats = c.insights?.data?.[0];
          const spend = Number(stats?.spend || 0);
          const clicks = Number(stats?.clicks || 0);
          const impressions = Number(stats?.impressions || 0);
          const idx = workspace.adCampaigns.findIndex((a) => a.id === `meta-${c.id}`);
          const record = {
            id: `meta-${c.id}`,
            blogId: brand.blogId,
            platform: 'metaAds' as const,
            name: c.name,
            objective: c.objective || 'AWARENESS',
            status: (c.status === 'ACTIVE' ? 'ACTIVE' : 'PAUSED') as 'ACTIVE' | 'PAUSED',
            dailyBudget: Math.round(Number(c.daily_budget || 0) / 100),
            spend,
            impressions,
            clicks,
            conversions: 0,
            revenue: 0
          };
          if (idx >= 0) workspace.adCampaigns[idx] = record;
          else workspace.adCampaigns.unshift(record);
        }
      }
      return `${totalImpr.toLocaleString()} ad impressions (30d)`;
    }

    if (network === 'youtube') {
      const isApiKey = cred.accessToken.startsWith('apikey:');
      const apiKey = isApiKey ? cred.accessToken.slice('apikey:'.length) : '';
      const chUrl = isApiKey
        ? `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&id=${encodeURIComponent(cred.accountId || '')}&key=${encodeURIComponent(apiKey)}`
        : 'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true';
      const chHeaders: Record<string, string> = isApiKey ? {} : { Authorization: `Bearer ${cred.accessToken}` };

      const chRes = await fetchWithTimeout(chUrl, { headers: chHeaders });
      if (!chRes.ok) return null;
      const cj = (await chRes.json()) as {
        items?: Array<{
          id: string;
          snippet?: { title?: string; customUrl?: string };
          statistics?: { subscriberCount?: string; viewCount?: string };
          contentDetails?: { relatedPlaylists?: { uploads?: string } };
        }>;
      };
      const ch = cj.items?.[0];
      if (!ch) return null;

      const subscribers = Number(ch.statistics?.subscriberCount || 0);
      const uploadsPlaylistId = ch.contentDetails?.relatedPlaylists?.uploads;
      let syncedVideos = 0;
      let recentViews = 0;
      let recentInteractions = 0;

      if (uploadsPlaylistId) {
        const plUrl = isApiKey
          ? `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(uploadsPlaylistId)}&maxResults=12&key=${encodeURIComponent(apiKey)}`
          : `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(uploadsPlaylistId)}&maxResults=12`;
        const plRes = await fetchWithTimeout(plUrl, { headers: chHeaders });
        if (plRes.ok) {
          const plj = (await plRes.json()) as {
            items?: Array<{ contentDetails?: { videoId?: string } }>;
          };
          const ids = (plj.items ?? [])
            .map((i) => i.contentDetails?.videoId)
            .filter((v): v is string => Boolean(v));
          if (ids.length > 0) {
            const vUrl = isApiKey
              ? `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${encodeURIComponent(ids.join(','))}&key=${encodeURIComponent(apiKey)}`
              : `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${encodeURIComponent(ids.join(','))}`;
            const vRes = await fetchWithTimeout(vUrl, { headers: chHeaders });
            if (vRes.ok) {
              const vj = (await vRes.json()) as {
                items?: Array<{
                  id: string;
                  snippet?: { title?: string; publishedAt?: string };
                  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
                }>;
              };
              const dateAgg = new Map<string, { views: number; inter: number }>();
              const posts: EvolutionPostRow[] = (vj.items ?? []).map((v) => {
                const views = Number(v.statistics?.viewCount || 0);
                const likes = Number(v.statistics?.likeCount || 0);
                const comments = Number(v.statistics?.commentCount || 0);
                const inter = likes + comments;
                recentViews += views;
                recentInteractions += inter;
                const pubDate = (v.snippet?.publishedAt || nowIso).slice(0, 10);
                const cur = dateAgg.get(pubDate) ?? { views: 0, inter: 0 };
                cur.views += views;
                cur.inter += inter;
                dateAgg.set(pubDate, cur);
                return {
                  id: `ext-yt-${v.id}`,
                  blogId: brand.blogId,
                  network: 'youtube',
                  title: (v.snippet?.title || 'YouTube video').slice(0, 96),
                  publishedAt: pubDate,
                  format: 'Video',
                  impressions: views,
                  reach: views,
                  engagementRate: views > 0 ? Number(((inter / views) * 100).toFixed(2)) : 0,
                  clicks: likes
                };
              });
              syncedVideos = posts.length;
              upsertTopPosts(workspace, posts);
              for (const [d, agg] of dateAgg.entries()) {
                upsertDailyPoint(workspace, brand.blogId, 'youtube', d, {
                  impressions: agg.views,
                  reach: agg.views,
                  interactions: agg.inter,
                  followers: subscribers
                });
              }
            }
          }
        }
      }

      upsertDailyPoint(workspace, brand.blogId, 'youtube', today, {
        followers: subscribers,
        impressions: recentViews || Number(ch.statistics?.viewCount || 0),
        reach: recentViews || Number(ch.statistics?.viewCount || 0),
        interactions: recentInteractions
      });
      return `${subscribers.toLocaleString()} subscribers, ${syncedVideos} videos`;
    }

    if (network === 'bluesky') {
      const actor = cred.accountId || (cred.accountHandle || '').replace(/^@/, '');
      if (!actor) return null;
      const profRes = await fetchWithTimeout(
        `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`
      );
      if (!profRes.ok) return null;
      const pj = (await profRes.json()) as { handle?: string; followersCount?: number };
      const followers = Number(pj.followersCount || 0);
      if (pj.handle) brand.connections.bluesky.accountHandle = `@${pj.handle}`;

      const feedRes = await fetchWithTimeout(
        `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&limit=15`
      );
      let postCount = 0;
      let totalInter = 0;
      if (feedRes.ok) {
        const fj = (await feedRes.json()) as {
          feed?: Array<{
            post: {
              uri: string;
              record?: { text?: string; createdAt?: string };
              likeCount?: number;
              repostCount?: number;
              replyCount?: number;
            };
          }>;
        };
        const dateMap = new Map<string, { inter: number; posts: number }>();
        const posts: EvolutionPostRow[] = (fj.feed ?? []).map((item) => {
          const likes = Number(item.post.likeCount || 0);
          const reposts = Number(item.post.repostCount || 0);
          const replies = Number(item.post.replyCount || 0);
          const inter = likes + reposts + replies;
          totalInter += inter;
          const pubDate = (item.post.record?.createdAt || nowIso).slice(0, 10);
          const cur = dateMap.get(pubDate) ?? { inter: 0, posts: 0 };
          cur.inter += inter;
          cur.posts += 1;
          dateMap.set(pubDate, cur);
          return {
            id: `ext-bsky-${item.post.uri.split('/').pop() || randomToken('p', 4)}`,
            blogId: brand.blogId,
            network: 'bluesky',
            title: (item.post.record?.text || 'Bluesky post').slice(0, 96),
            publishedAt: pubDate,
            format: 'Post',
            impressions: Math.max(inter, followers),
            reach: Math.max(inter, followers),
            engagementRate: followers > 0 ? Number(((inter / followers) * 100).toFixed(2)) : 0,
            clicks: reposts
          };
        });
        postCount = posts.length;
        upsertTopPosts(workspace, posts);
        for (const [d, agg] of dateMap.entries()) {
          upsertDailyPoint(workspace, brand.blogId, 'bluesky', d, {
            impressions: Math.max(agg.inter, agg.posts * Math.max(1, Math.round(followers * 0.25))),
            reach: Math.max(agg.inter, followers),
            interactions: agg.inter,
            followers
          });
        }
      }
      upsertDailyPoint(workspace, brand.blogId, 'bluesky', today, {
        followers,
        interactions: totalInter
      });
      return `${followers.toLocaleString()} followers, ${postCount} posts`;
    }

    if (network === 'twitter') {
      const targetId = cred.accountId;
      const userUrl = targetId
        ? `https://api.twitter.com/2/users/${encodeURIComponent(targetId)}?user.fields=public_metrics`
        : 'https://api.twitter.com/2/users/me?user.fields=public_metrics';
      const uRes = await fetchWithTimeout(userUrl, {
        headers: { Authorization: `Bearer ${cred.accessToken}` }
      });
      if (!uRes.ok) return null;
      const uj = (await uRes.json()) as {
        data?: { id: string; public_metrics?: { followers_count?: number } };
      };
      const uid = uj.data?.id || targetId;
      const followers = Number(uj.data?.public_metrics?.followers_count || 0);

      let postCount = 0;
      if (uid) {
        const tRes = await fetchWithTimeout(
          `https://api.twitter.com/2/users/${encodeURIComponent(uid)}/tweets?tweet.fields=public_metrics,created_at&max_results=15`,
          { headers: { Authorization: `Bearer ${cred.accessToken}` } }
        );
        if (tRes.ok) {
          const tj = (await tRes.json()) as {
            data?: Array<{
              id: string;
              text: string;
              created_at?: string;
              public_metrics?: {
                impression_count?: number;
                like_count?: number;
                retweet_count?: number;
                reply_count?: number;
              };
            }>;
          };
          const dateAgg = new Map<string, { impr: number; inter: number }>();
          const posts: EvolutionPostRow[] = (tj.data ?? []).map((tw) => {
            const impr = Number(tw.public_metrics?.impression_count || 0);
            const inter =
              Number(tw.public_metrics?.like_count || 0) +
              Number(tw.public_metrics?.retweet_count || 0) +
              Number(tw.public_metrics?.reply_count || 0);
            const d = (tw.created_at || nowIso).slice(0, 10);
            const cur = dateAgg.get(d) ?? { impr: 0, inter: 0 };
            cur.impr += impr;
            cur.inter += inter;
            dateAgg.set(d, cur);
            return {
              id: `ext-x-${tw.id}`,
              blogId: brand.blogId,
              network: 'twitter',
              title: tw.text.slice(0, 96),
              publishedAt: d,
              format: 'Post',
              impressions: impr,
              reach: impr,
              engagementRate: impr > 0 ? Number(((inter / impr) * 100).toFixed(2)) : 0,
              clicks: Number(tw.public_metrics?.retweet_count || 0)
            };
          });
          postCount = posts.length;
          upsertTopPosts(workspace, posts);
          for (const [d, agg] of dateAgg.entries()) {
            upsertDailyPoint(workspace, brand.blogId, 'twitter', d, {
              impressions: agg.impr,
              reach: agg.impr,
              interactions: agg.inter,
              followers
            });
          }
        }
      }
      upsertDailyPoint(workspace, brand.blogId, 'twitter', today, { followers });
      return `${followers.toLocaleString()} followers, ${postCount} posts`;
    }

    if (network === 'tiktok') {
      const uRes = await fetchWithTimeout('https://open.tiktokapis.com/v2/user/info/?fields=follower_count,likes_count,video_count', {
        headers: { Authorization: `Bearer ${cred.accessToken}` }
      });
      if (!uRes.ok) return null;
      const uj = (await uRes.json()) as {
        data?: { user?: { follower_count?: number; likes_count?: number } };
      };
      const followers = Number(uj.data?.user?.follower_count || 0);
      let postCount = 0;
      let viewsTotal = 0;

      const vRes = await fetchWithTimeout(
        'https://open.tiktokapis.com/v2/video/list/?fields=id,title,create_time,view_count,like_count,comment_count,share_count',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cred.accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ max_count: 15 })
        }
      );
      if (vRes.ok) {
        const vj = (await vRes.json()) as {
          data?: {
            videos?: Array<{
              id: string;
              title?: string;
              create_time?: number;
              view_count?: number;
              like_count?: number;
              comment_count?: number;
              share_count?: number;
            }>;
          };
        };
        const posts: EvolutionPostRow[] = (vj.data?.videos ?? []).map((v) => {
          const views = Number(v.view_count || 0);
          const inter = Number(v.like_count || 0) + Number(v.comment_count || 0) + Number(v.share_count || 0);
          viewsTotal += views;
          const pubDate = v.create_time ? new Date(v.create_time * 1000).toISOString().slice(0, 10) : today;
          upsertDailyPoint(workspace, brand.blogId, 'tiktok', pubDate, {
            impressions: views,
            reach: views,
            interactions: inter,
            followers
          });
          return {
            id: `ext-tt-${v.id}`,
            blogId: brand.blogId,
            network: 'tiktok',
            title: (v.title || 'TikTok video').slice(0, 96),
            publishedAt: pubDate,
            format: 'Video',
            impressions: views,
            reach: views,
            engagementRate: views > 0 ? Number(((inter / views) * 100).toFixed(2)) : 0,
            clicks: Number(v.share_count || 0)
          };
        });
        postCount = posts.length;
        upsertTopPosts(workspace, posts);
      }
      upsertDailyPoint(workspace, brand.blogId, 'tiktok', today, {
        followers,
        impressions: viewsTotal,
        reach: viewsTotal
      });
      return `${followers.toLocaleString()} followers, ${postCount} videos`;
    }

    if (network === 'threads') {
      const r = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me/threads?fields=id,text,media_type,timestamp&limit=12&access_token=${encodeURIComponent(cred.accessToken)}`
      );
      if (!r.ok) return null;
      const tj = (await r.json()) as {
        data?: Array<{ id: string; text?: string; media_type?: string; timestamp?: string }>;
      };
      const posts: EvolutionPostRow[] = (tj.data ?? []).map((p) => ({
        id: `ext-th-${p.id}`,
        blogId: brand.blogId,
        network: 'threads',
        title: (p.text || 'Threads post').slice(0, 96),
        publishedAt: (p.timestamp || nowIso).slice(0, 10),
        format: p.media_type || 'Post',
        impressions: 0,
        reach: 0,
        engagementRate: 0,
        clicks: 0
      }));
      upsertTopPosts(workspace, posts);
      return `${posts.length} Threads synced`;
    }

    if (network === 'pinterest') {
      const r = await fetchWithTimeout('https://api.pinterest.com/v5/user_account', {
        headers: { Authorization: `Bearer ${cred.accessToken}` }
      });
      if (!r.ok) return null;
      const j = (await r.json()) as { follower_count?: number; monthly_views?: number };
      const followers = Number(j.follower_count || 0);
      const views = Number(j.monthly_views || 0);
      upsertDailyPoint(workspace, brand.blogId, 'pinterest', today, {
        followers,
        impressions: views,
        reach: views
      });
      return `${followers.toLocaleString()} followers`;
    }

    if (network === 'twitch' && cred.accountId) {
      let clientId = '';
      let accessToken = cred.accessToken;
      if (cred.accessToken.includes(':')) {
        const parts = cred.accessToken.split(':', 2);
        clientId = parts[0].trim();
        accessToken = parts[1].trim();
      } else {
        const globalMeta = await params.repo.getGlobalMeta();
        clientId = resolveProviderCredentials('twitch', params.env, globalMeta).clientId;
      }
      if (!clientId) return null;
      const headers = { 'Client-Id': clientId, Authorization: `Bearer ${accessToken}` };
      const fRes = await fetchWithTimeout(
        `https://api.twitch.tv/helix/channels/followers?broadcaster_id=${encodeURIComponent(cred.accountId)}`,
        { headers }
      );
      let followers = 0;
      if (fRes.ok) {
        const fj = (await fRes.json()) as { total?: number };
        followers = Number(fj.total || 0);
      }
      const vRes = await fetchWithTimeout(
        `https://api.twitch.tv/helix/videos?user_id=${encodeURIComponent(cred.accountId)}&first=10`,
        { headers }
      );
      let viewsSum = 0;
      if (vRes.ok) {
        const vj = (await vRes.json()) as {
          data?: Array<{ id: string; title: string; created_at: string; view_count: number }>;
        };
        const posts: EvolutionPostRow[] = (vj.data ?? []).map((v) => {
          viewsSum += Number(v.view_count || 0);
          return {
            id: `ext-tw-${v.id}`,
            blogId: brand.blogId,
            network: 'twitch',
            title: v.title.slice(0, 96),
            publishedAt: (v.created_at || nowIso).slice(0, 10),
            format: 'VOD',
            impressions: Number(v.view_count || 0),
            reach: Number(v.view_count || 0),
            engagementRate: 0,
            clicks: 0
          };
        });
        upsertTopPosts(workspace, posts);
      }
      upsertDailyPoint(workspace, brand.blogId, 'twitch', today, {
        followers,
        impressions: viewsSum,
        reach: viewsSum
      });
      return `${followers.toLocaleString()} followers, ${viewsSum.toLocaleString()} VOD views`;
    }

    if (network === 'linkedin') {
      const r = await fetchWithTimeout('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${cred.accessToken}` }
      });
      if (!r.ok) return null;
      return 'LinkedIn profile verified';
    }
  } catch {
    return null;
  }

  return null;
}

export async function syncBrandChannelMetrics(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  workspace: BeeloftDatabase;
  brand: Brand;
}): Promise<ChannelSyncSummary> {
  const syncedNetworks: string[] = [];
  const skippedNetworks: string[] = [];
  const details: Record<string, string> = {};
  const nowIso = new Date().toISOString();

  for (const conn of Object.values(params.brand.connections)) {
    if (!conn.connected) continue;
    if (conn.network === 'web') {
      const hits = await params.repo.listWebEventsSince(
        params.brand.blogId,
        new Date(Date.now() - 30 * 86400000).toISOString(),
        2000
      );
      syncedNetworks.push('web');
      details.web = `${hits.length} live D1 web events (30d)`;
      conn.lastSync = nowIso;
      continue;
    }

    const stored = await params.repo.getOAuthCredential(params.brand.blogId, conn.network);
    if (!stored?.accessToken) {
      conn.verified = false;
      conn.authMode = 'unverified';
      skippedNetworks.push(conn.network);
      details[conn.network] = 'Missing real OAuth2/API credential. Reconnect with real account.';
      continue;
    }

    const resultDetail = await syncSingleChannel({
      repo: params.repo,
      env: params.env,
      workspace: params.workspace,
      brand: params.brand,
      network: conn.network,
      cred: stored
    });

    if (resultDetail) {
      conn.verified = true;
      conn.lastSync = nowIso;
      syncedNetworks.push(conn.network);
      details[conn.network] = resultDetail;
    } else {
      skippedNetworks.push(conn.network);
      details[conn.network] = 'Upstream API did not return stats (check token scope or expiry).';
    }
  }

  return { syncedNetworks, skippedNetworks, details };
}

export async function verifyLiveWebsiteTracker(params: {
  rawUrl: string;
  trackingKey: string;
}): Promise<WebsiteVerificationResult> {
  const normalizedInput = /^https?:\/\//i.test(params.rawUrl.trim())
    ? params.rawUrl.trim()
    : `https://${params.rawUrl.trim()}`;
  const safeUrl = sanitizePublicHttpsUrl(normalizedInput);
  if (!safeUrl) {
    return {
      url: normalizedInput,
      domain: '',
      reachable: false,
      statusCode: 0,
      pageTitle: null,
      trackerDetected: false,
      keyMatched: false,
      trackingKey: params.trackingKey,
      error: 'Enter a valid public https:// website domain (localhost and private IPs are blocked).'
    };
  }

  const parsed = new URL(safeUrl);
  try {
    const res = await fetchWithTimeout(
      safeUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'User-Agent': 'BeeloftMetric-SiteVerifier/1.0'
        }
      },
      8000
    );
    const html = await res.text();
    const titleMatch = html.match(/<title[^>]*>([^<]{1,180})<\/title>/i);
    const pageTitle = titleMatch ? titleMatch[1].trim() : null;
    const trackerDetected = /tracker\.js/i.test(html);
    const keyMatched = Boolean(params.trackingKey && html.includes(params.trackingKey));

    return {
      url: safeUrl,
      domain: parsed.hostname,
      reachable: res.ok,
      statusCode: res.status,
      pageTitle,
      trackerDetected,
      keyMatched,
      trackingKey: params.trackingKey
    };
  } catch (err) {
    return {
      url: safeUrl,
      domain: parsed.hostname,
      reachable: false,
      statusCode: 0,
      pageTitle: null,
      trackerDetected: false,
      keyMatched: false,
      trackingKey: params.trackingKey,
      error: err instanceof Error ? err.message : 'Unable to fetch website HTML.'
    };
  }
}

const PUBLISH_SUPPORTED_NETWORKS = new Set<NetworkKey>([
  'twitter',
  'bluesky',
  'threads',
  'facebook',
  'instagram',
  'linkedin'
]);

export async function publishPostToConnectedNetworks(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  workspace: BeeloftDatabase;
  post: PlannerPost;
}): Promise<{ allSucceeded: boolean; summaryNote: string; deliveryResults: PostDeliveryResult[] }> {
  const results: string[] = [];
  const deliveryResults: PostDeliveryResult[] = [];
  let anyFailure = params.post.networks.length === 0;
  const nowIso = new Date().toISOString();

  for (const net of params.post.networks) {
    if (!PUBLISH_SUPPORTED_NETWORKS.has(net)) {
      anyFailure = true;
      const detail = 'Direct publishing API is not supported for this network';
      deliveryResults.push({ network: net, status: 'UNSUPPORTED', detail, attemptedAt: nowIso });
      results.push(`${net}: unsupported (${detail})`);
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
      deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
      results.push(`${net}: failed (${detail})`);
      continue;
    }

    const cred = await ensureFreshOAuthCredential({
      repo: params.repo,
      env: params.env,
      cred: storedCred
    });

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
        if (!res.ok) {
          anyFailure = true;
          const detail = `HTTP ${res.status}`;
          deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
          results.push(`twitter: ${detail}`);
        } else {
          deliveryResults.push({ network: net, status: 'PUBLISHED', detail: 'Posted live', attemptedAt: nowIso });
          results.push('twitter: posted live');
        }
      } else if (net === 'bluesky') {
        if (!cred.accountId) {
          anyFailure = true;
          const detail = 'Connected Bluesky credential is missing account DID';
          deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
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
                text: params.post.text.slice(0, 300),
                createdAt: new Date().toISOString()
              }
            })
          });
          if (!res.ok) {
            anyFailure = true;
            const detail = `HTTP ${res.status}`;
            deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
            results.push(`bluesky: ${detail}`);
          } else {
            deliveryResults.push({ network: net, status: 'PUBLISHED', detail: 'Posted live', attemptedAt: nowIso });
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
          deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
          results.push(`threads: ${detail}`);
        } else {
          const pRes = await fetchWithTimeout(
            `https://graph.threads.net/v1.0/me/threads_publish?creation_id=${encodeURIComponent(cj.id)}&access_token=${encodeURIComponent(cred.accessToken)}`,
            { method: 'POST' }
          );
          if (!pRes.ok) {
            anyFailure = true;
            const detail = `publish HTTP ${pRes.status}`;
            deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
            results.push(`threads: ${detail}`);
          } else {
            deliveryResults.push({ network: net, status: 'PUBLISHED', detail: 'Posted live', attemptedAt: nowIso });
            results.push('threads: posted live');
          }
        }
      } else if (net === 'facebook') {
        if (!cred.accountId) {
          anyFailure = true;
          const detail = 'Connected Facebook credential is missing Page ID';
          deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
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
          if (!res.ok) {
            anyFailure = true;
            const detail = `HTTP ${res.status}`;
            deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
            results.push(`facebook: ${detail}`);
          } else {
            deliveryResults.push({ network: net, status: 'PUBLISHED', detail: 'Posted live', attemptedAt: nowIso });
            results.push('facebook: posted live');
          }
        }
      } else if (net === 'instagram') {
        const mediaUrl = params.post.media[0]?.url;
        if (!cred.accessToken.startsWith('igdirect:') && !cred.accountId) {
          anyFailure = true;
          const detail = 'Connected Instagram credential is missing Business Account ID';
          deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
          results.push(`instagram: ${detail}`);
        } else if (!mediaUrl) {
          anyFailure = true;
          const detail = 'media attachment required by Instagram Graph API';
          deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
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
            deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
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
            if (!pubRes.ok) {
              anyFailure = true;
              const detail = `publish HTTP ${pubRes.status}`;
              deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
              results.push(`instagram: ${detail}`);
            } else {
              deliveryResults.push({ network: net, status: 'PUBLISHED', detail: 'Posted live', attemptedAt: nowIso });
              results.push('instagram: posted live');
            }
          }
        }
      } else if (net === 'linkedin') {
        if (!cred.accountId) {
          anyFailure = true;
          const detail = 'Connected LinkedIn credential is missing member URN ID';
          deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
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
          if (!res.ok) {
            anyFailure = true;
            const detail = `HTTP ${res.status}`;
            deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
            results.push(`linkedin: ${detail}`);
          } else {
            deliveryResults.push({ network: net, status: 'PUBLISHED', detail: 'Posted live', attemptedAt: nowIso });
            results.push('linkedin: posted live');
          }
        }
      }
    } catch (err) {
      anyFailure = true;
      const detail = err instanceof Error ? err.message : 'network failure';
      deliveryResults.push({ network: net, status: 'FAILED', detail, attemptedAt: nowIso });
      results.push(`${net}: ${detail}`);
    }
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
        publishedAt: nowIso.slice(0, 10),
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

      if (!params.commentId && !params.recipientId) {
        return {
          status: 'FAILED',
          detail: 'Missing external Instagram recipient or comment ID for outbound delivery'
        };
      }
      const recipient = params.commentId
        ? { comment_id: params.commentId }
        : { id: params.recipientId! };
      const res = await fetchWithTimeout(`${graphBase}/${targetNode}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient,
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

      if (!cred.accountId || (!params.commentId && !params.recipientId)) {
        return {
          status: 'FAILED',
          detail: 'Missing Facebook Page ID or external recipient ID for outbound delivery'
        };
      }
      const recipient = params.commentId
        ? { comment_id: params.commentId }
        : { id: params.recipientId! };
      const res = await fetchWithTimeout(
        `https://graph.facebook.com/v20.0/${encodeURIComponent(cred.accountId)}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipient,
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
