import { fetchWithTimeout } from '../security/authGuard.js';
import { hmacSha256Hex } from '../security/crypto.js';
import {
  metaGraphUrl,
  resolveMetaGraphVersion,
  resolveProviderCredentials
} from './socialTransport.js';
import type {
  EdgeEnv,
  OAuthAppProviderKey,
  PlatformGlobalMeta,
  SocialAuthProvider
} from '../types.js';

export const SOCIAL_AUTH_PROVIDERS: readonly SocialAuthProvider[] = [
  'google',
  'facebook',
  'github'
] as const;

export function parseSocialAuthProvider(raw: unknown): SocialAuthProvider | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase();
  if (clean === 'google' || clean === 'facebook' || clean === 'github') {
    return clean;
  }
  return null;
}

export function mapSocialAuthToAppProvider(provider: SocialAuthProvider): OAuthAppProviderKey {
  if (provider === 'facebook') return 'facebook_login';
  return provider;
}

export function resolveSocialAuthCredentials(
  provider: SocialAuthProvider,
  env?: EdgeEnv,
  globalMeta?: PlatformGlobalMeta | null
): { clientId: string; clientSecret: string; source: 'env' | 'admin' | 'none' } {
  const resolved = resolveProviderCredentials(mapSocialAuthToAppProvider(provider), env, globalMeta);
  return {
    clientId: resolved.clientId,
    clientSecret: resolved.clientSecret,
    source: resolved.source
  };
}

export function getAvailableSocialAuthProviders(
  env?: EdgeEnv,
  globalMeta?: PlatformGlobalMeta | null
): Record<SocialAuthProvider, boolean> {
  return {
    google: Boolean(
      resolveSocialAuthCredentials('google', env, globalMeta).clientId &&
        resolveSocialAuthCredentials('google', env, globalMeta).clientSecret
    ),
    facebook: Boolean(
      resolveSocialAuthCredentials('facebook', env, globalMeta).clientId &&
        resolveSocialAuthCredentials('facebook', env, globalMeta).clientSecret
    ),
    github: Boolean(
      resolveSocialAuthCredentials('github', env, globalMeta).clientId &&
        resolveSocialAuthCredentials('github', env, globalMeta).clientSecret
    )
  };
}

export function sanitizePostAuthRedirectPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return null;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return null;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return null;
  }
  return trimmed;
}

export function sanitizeSocialDisplayName(rawName: unknown, email: string): string {
  const candidate = typeof rawName === 'string' ? rawName : '';
  const cleaned = candidate
    .replace(/[\x00-\x1f\x7f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  if (cleaned.length >= 2) return cleaned;
  const local = (email.split('@')[0] || 'Voution User')
    .replace(/[\x00-\x1f\x7f<>]/g, '')
    .trim()
    .slice(0, 80);
  return local.length >= 2 ? local : 'Voution User';
}

export function socialAuthCallbackUrl(origin: string, provider: SocialAuthProvider): string {
  return `${origin.replace(/\/+$/, '')}/api/v2/auth/oauth/${provider}/callback`;
}

export function buildSocialAuthorizeUrl(params: {
  provider: SocialAuthProvider;
  clientId: string;
  origin: string;
  state: string;
  codeChallenge: string;
  env?: EdgeEnv;
}): string {
  const redirectUri = socialAuthCallbackUrl(params.origin, params.provider);

  if (params.provider === 'google') {
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.searchParams.set('client_id', params.clientId);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'openid email profile');
    u.searchParams.set('state', params.state);
    u.searchParams.set('code_challenge', params.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    u.searchParams.set('prompt', 'select_account');
    return u.toString();
  }

  if (params.provider === 'facebook') {
    const ver = resolveMetaGraphVersion(params.env);
    const u = new URL(`https://www.facebook.com/${ver}/dialog/oauth`);
    u.searchParams.set('client_id', params.clientId);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'public_profile,email');
    u.searchParams.set('state', params.state);
    u.searchParams.set('auth_type', 'rerequest');
    return u.toString();
  }

  const u = new URL('https://github.com/login/oauth/authorize');
  u.searchParams.set('client_id', params.clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', 'read:user user:email');
  u.searchParams.set('state', params.state);
  u.searchParams.set('code_challenge', params.codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

export interface VerifiedSocialProfile {
  provider: SocialAuthProvider;
  providerUserId: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

export async function exchangeSocialAuthCode(params: {
  provider: SocialAuthProvider;
  code: string;
  codeVerifier: string;
  origin: string;
  env?: EdgeEnv;
  globalMeta?: PlatformGlobalMeta | null;
}): Promise<{ ok: true; profile: VerifiedSocialProfile } | { ok: false; error: string }> {
  const creds = resolveSocialAuthCredentials(params.provider, params.env, params.globalMeta);
  if (!creds.clientId || !creds.clientSecret) {
    return { ok: false, error: `${params.provider} sign-in is not configured yet.` };
  }
  const redirectUri = socialAuthCallbackUrl(params.origin, params.provider);

  if (params.provider === 'google') {
    const tokRes = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: params.code,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: redirectUri,
        code_verifier: params.codeVerifier
      })
    });
    const tokJson = (await tokRes.json().catch(() => ({}))) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokRes.ok || !tokJson.access_token) {
      return {
        ok: false,
        error: tokJson.error_description || tokJson.error || 'Google sign-in token exchange failed.'
      };
    }

    const userRes = await fetchWithTimeout('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokJson.access_token}` }
    });
    const userJson = (await userRes.json().catch(() => ({}))) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };
    const sub = typeof userJson.sub === 'string' ? userJson.sub.trim() : '';
    const email = typeof userJson.email === 'string' ? userJson.email.trim().toLowerCase() : '';
    if (!userRes.ok || !sub || !email) {
      return { ok: false, error: 'Unable to read your Google account profile.' };
    }
    if (userJson.email_verified !== true) {
      return {
        ok: false,
        error: 'Your Google email address must be verified before signing in.'
      };
    }
    return {
      ok: true,
      profile: {
        provider: 'google',
        providerUserId: sub,
        email,
        emailVerified: true,
        name: sanitizeSocialDisplayName(userJson.name, email)
      }
    };
  }

  if (params.provider === 'facebook') {
    const tokUrl = metaGraphUrl('/oauth/access_token', params.env);
    const tokRes = await fetchWithTimeout(tokUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: redirectUri,
        code: params.code
      })
    });
    const tokJson = (await tokRes.json().catch(() => ({}))) as {
      access_token?: string;
      error?: { message?: string };
    };
    if (!tokRes.ok || !tokJson.access_token) {
      return {
        ok: false,
        error: tokJson.error?.message || 'Facebook sign-in token exchange failed.'
      };
    }

    const proof = await hmacSha256Hex(creds.clientSecret, tokJson.access_token);
    const meUrl = new URL(metaGraphUrl('/me', params.env));
    meUrl.searchParams.set('fields', 'id,name,email');
    meUrl.searchParams.set('appsecret_proof', proof);

    const meRes = await fetchWithTimeout(meUrl.toString(), {
      headers: { Authorization: `Bearer ${tokJson.access_token}` }
    });
    const meJson = (await meRes.json().catch(() => ({}))) as {
      id?: string;
      name?: string;
      email?: string;
      error?: { message?: string };
    };
    const fbId = typeof meJson.id === 'string' ? meJson.id.trim() : '';
    const email = typeof meJson.email === 'string' ? meJson.email.trim().toLowerCase() : '';
    if (!meRes.ok || !fbId) {
      return {
        ok: false,
        error: meJson.error?.message || 'Unable to read your Facebook account profile.'
      };
    }
    if (!email || !email.includes('@')) {
      return {
        ok: false,
        error:
          'Facebook did not provide an email address. Grant email permission on Facebook or sign in with email.'
      };
    }
    return {
      ok: true,
      profile: {
        provider: 'facebook',
        providerUserId: fbId,
        email,
        emailVerified: true,
        name: sanitizeSocialDisplayName(meJson.name, email)
      }
    };
  }

  // GitHub OAuth 2.0 + PKCE + strictly verified primary email lookup
  const tokRes = await fetchWithTimeout('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'Voution-Auth/1.0'
    },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code: params.code,
      redirect_uri: redirectUri,
      code_verifier: params.codeVerifier
    })
  });
  const tokJson = (await tokRes.json().catch(() => ({}))) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!tokRes.ok || !tokJson.access_token) {
    return {
      ok: false,
      error: tokJson.error_description || tokJson.error || 'GitHub sign-in token exchange failed.'
    };
  }

  const ghHeaders = {
    Authorization: `Bearer ${tokJson.access_token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Voution-Auth/1.0'
  };
  const [userRes, emailsRes] = await Promise.all([
    fetchWithTimeout('https://api.github.com/user', { headers: ghHeaders }),
    fetchWithTimeout('https://api.github.com/user/emails', { headers: ghHeaders })
  ]);
  const userJson = (await userRes.json().catch(() => ({}))) as {
    id?: number | string;
    name?: string | null;
    login?: string | null;
  };
  const emailsJson = (await emailsRes.json().catch(() => [])) as Array<{
    email?: string;
    primary?: boolean;
    verified?: boolean;
  }>;

  const ghId =
    userJson.id !== undefined && userJson.id !== null ? String(userJson.id).trim() : '';
  if (!userRes.ok || !ghId) {
    return { ok: false, error: 'Unable to read your GitHub account profile.' };
  }

  const verifiedList = Array.isArray(emailsJson)
    ? emailsJson.filter((e) => e && e.verified === true && typeof e.email === 'string' && e.email.includes('@'))
    : [];
  const chosen = verifiedList.find((e) => e.primary) || verifiedList[0];
  if (!chosen?.email) {
    return {
      ok: false,
      error: 'GitHub did not return a verified email address. Verify an email in your GitHub settings first.'
    };
  }
  const email = chosen.email.trim().toLowerCase();
  return {
    ok: true,
    profile: {
      provider: 'github',
      providerUserId: ghId,
      email,
      emailVerified: true,
      name: sanitizeSocialDisplayName(userJson.name || userJson.login, email)
    }
  };
}
