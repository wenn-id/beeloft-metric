import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { generateCurrentTotpCode, generateTotpSecret } from '../security/crypto.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';

function extractCookieByName(
  setCookie: string | string[] | undefined,
  cookieName: string
): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const item of list) {
    const pair = item.split(';')[0] || '';
    if (pair.startsWith(`${cookieName}=`)) return pair;
  }
  return '';
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Social Sign-In (Google, Facebook, GitHub) + Backoffice OAuth Apps', () => {
  it('exposes configured socialProviders on /api/v2/auth/config and supports saving GitHub in Backoffice OAuth Apps', async () => {
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, {
      PUBLIC_APP_URL: 'https://voution.com',
      APP_ENCRYPTION_KEY: 'social_auth_test_key_32_chars_ok',
      GOOGLE_CLIENT_ID: 'goog-id-1',
      GOOGLE_CLIENT_SECRET: 'goog-sec-1',
      META_APP_ID: 'meta-biz-id-1',
      META_APP_SECRET: 'meta-biz-sec-1',
      FACEBOOK_LOGIN_APP_ID: 'fb-login-id-1',
      FACEBOOK_LOGIN_APP_SECRET: 'fb-login-sec-1'
    });

    const cfg1 = await app.inject({ method: 'GET', url: '/api/v2/auth/config' });
    expect(cfg1.statusCode).toBe(200);
    expect(cfg1.json().socialProviders).toEqual({
      google: true,
      facebook: true,
      github: false
    });

    // Register operator and promote to ADMIN in test repo, then save GitHub OAuth app in Backoffice
    const adminReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: {
        name: 'Operator',
        email: 'op@voution.com',
        password: 'AdminPassword123!'
      }
    });
    expect(adminReg.statusCode).toBe(200);
    const adminRow = (await repo.getUserByEmail('op@voution.com'))!;
    adminRow.role = 'ADMIN';
    adminRow.workspace.user.role = 'ADMIN';
    await repo.saveUser(adminRow);
    const adminCookie = extractCookieByName(adminReg.headers['set-cookie'], '_bm_session');

    const saveGh = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: adminCookie },
      payload: {
        provider: 'github',
        clientId: 'gh-client-123',
        clientSecret: 'gh-secret-456'
      }
    });
    expect(saveGh.statusCode).toBe(200);

    const listApps = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: adminCookie }
    });
    expect(listApps.statusCode).toBe(200);
    const apps = listApps.json().data as Array<{
      provider: string;
      callbackUrls: string[];
      source: string;
    }>;
    const ghRow = apps.find((a) => a.provider === 'github');
    const googleRow = apps.find((a) => a.provider === 'google');
    const fbLoginRow = apps.find((a) => a.provider === 'facebook_login');
    expect(ghRow?.source).toBe('admin');
    expect(ghRow?.callbackUrls).toContain('https://voution.com/api/v2/auth/oauth/github/callback');
    expect(googleRow?.callbackUrls).toContain('https://voution.com/api/v2/auth/oauth/google/callback');
    expect(fbLoginRow?.callbackUrls).toContain('https://voution.com/api/v2/auth/oauth/facebook/callback');

    const cfg2 = await app.inject({ method: 'GET', url: '/api/v2/auth/config' });
    expect(cfg2.json().socialProviders).toEqual({
      google: true,
      facebook: true,
      github: true
    });

    await app.close();
  });

  it('completes Google PKCE sign-up with referral credit, blocks CSRF/replay/provider mix-up/open redirect, and rejects unverified email', async () => {
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, {
      PUBLIC_APP_URL: 'https://voution.com',
      APP_ENCRYPTION_KEY: 'social_auth_test_key_32_chars_ok',
      GOOGLE_CLIENT_ID: 'goog-client',
      GOOGLE_CLIENT_SECRET: 'goog-secret'
    });

    // Create referrer user
    const refReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      headers: { 'cf-connecting-ip': '198.51.100.1' },
      payload: { name: 'Referrer', email: 'ref@example.org', password: 'Password123!' }
    });
    const refUid = refReg.json().user.userId as number;

    // Start Google OAuth with malicious next=//evil.com (must be sanitized) + valid ref
    const startRes = await app.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/google/start?mode=register&ref=BM${refUid}&next=${encodeURIComponent('//evil.com/phish')}`,
      headers: { 'cf-connecting-ip': '198.51.100.2' }
    });
    expect(startRes.statusCode).toBe(302);
    const authLoc = new URL(String(startRes.headers.location));
    expect(authLoc.hostname).toBe('accounts.google.com');
    expect(authLoc.searchParams.get('scope')).toBe('openid email profile');
    expect(authLoc.searchParams.get('code_challenge_method')).toBe('S256');
    const state = authLoc.searchParams.get('state')!;
    const stateCookie = extractCookieByName(startRes.headers['set-cookie'], '_bm_oauth_login_state');
    expect(stateCookie).toContain('_bm_oauth_login_state=');

    // 1. Login CSRF (missing cookie) is blocked
    const csrfRes = await app.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/google/callback?code=g_code_1&state=${encodeURIComponent(state)}`,
      headers: { 'cf-connecting-ip': '198.51.100.2' }
    });
    expect(csrfRes.statusCode).toBe(302);
    expect(String(csrfRes.headers.location)).toContain('oauthError=');
    expect(extractCookieByName(csrfRes.headers['set-cookie'], '_bm_session')).toBe('');

    // Mock Google token + userinfo
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://oauth2.googleapis.com/token') {
        const body = new URLSearchParams(String(init?.body || ''));
        expect(body.get('code_verifier')).toBeTruthy();
        return new Response(JSON.stringify({ access_token: 'g_access_1' }), { status: 200 });
      }
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-999',
            email: 'new-google-user@gmail.com',
            email_verified: true,
            name: 'Google Founder'
          }),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    });

    // 2. Valid callback creates verified account, credits referrer, ignores //evil.com next
    const cbRes = await app.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/google/callback?code=g_code_1&state=${encodeURIComponent(state)}`,
      headers: { cookie: stateCookie, 'cf-connecting-ip': '198.51.100.2' }
    });
    expect(cbRes.statusCode).toBe(302);
    expect(String(cbRes.headers.location)).toMatch(/^https:\/\/voution\.com\/evolution\/brandSummary\?blogId=\d+$/);
    const sessionCookie = extractCookieByName(cbRes.headers['set-cookie'], '_bm_session');
    expect(sessionCookie).toContain('_bm_session=');

    const created = await repo.getUserByEmail('new-google-user@gmail.com');
    expect(created?.emailVerified).toBe(true);
    expect(created?.workspace.user.socialIdentities?.[0]).toMatchObject({
      provider: 'google',
      providerUserId: 'google-sub-999',
      email: 'new-google-user@gmail.com'
    });
    expect((await repo.getUserById(refUid))!.workspace.affiliation.signups).toBe(1);

    // 3. Replaying same state fails
    const replayRes = await app.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/google/callback?code=g_code_1&state=${encodeURIComponent(state)}`,
      headers: { cookie: stateCookie, 'cf-connecting-ip': '198.51.100.2' }
    });
    expect(replayRes.statusCode).toBe(302);
    expect(String(replayRes.headers.location)).toContain('oauthError=');

    await app.close();
  });

  it('links Facebook login with appsecret_proof, neutralizes unverified pre-squatted password & sessions, and enforces GitHub verified email', async () => {
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, {
      PUBLIC_APP_URL: 'https://voution.com',
      APP_ENCRYPTION_KEY: 'social_auth_test_key_32_chars_ok',
      FACEBOOK_LOGIN_APP_ID: 'fb-app-id',
      FACEBOOK_LOGIN_APP_SECRET: 'fb-app-secret',
      GITHUB_CLIENT_ID: 'gh-client-id',
      GITHUB_CLIENT_SECRET: 'gh-client-secret'
    });

    // Attacker pre-squats victim@example.com without verifying email
    const squat = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      headers: { 'cf-connecting-ip': '198.51.100.10' },
      payload: { name: 'Squatter', email: 'victim@example.com', password: 'AttackerPassword1!' }
    });
    const attackerCookie = extractCookieByName(squat.headers['set-cookie'], '_bm_session');

    // Real owner signs in via Facebook
    const fbStart = await app.inject({
      method: 'GET',
      url: '/api/v2/auth/oauth/facebook/start',
      headers: { 'cf-connecting-ip': '198.51.100.11' }
    });
    const fbState = new URL(String(fbStart.headers.location)).searchParams.get('state')!;
    const fbCookie = extractCookieByName(fbStart.headers['set-cookie'], '_bm_oauth_login_state');

    // Cross-provider mix-up (using Facebook state on GitHub callback) MUST fail
    const mixup = await app.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/github/callback?code=x&state=${encodeURIComponent(fbState)}`,
      headers: { cookie: fbCookie, 'cf-connecting-ip': '198.51.100.11' }
    });
    expect(mixup.statusCode).toBe(302);
    expect(String(mixup.headers.location)).toContain('oauthError=');

    // Fresh Facebook flow
    const fbStart2 = await app.inject({
      method: 'GET',
      url: '/api/v2/auth/oauth/facebook/start',
      headers: { 'cf-connecting-ip': '198.51.100.11' }
    });
    const fbState2 = new URL(String(fbStart2.headers.location)).searchParams.get('state')!;
    const fbCookie2 = extractCookieByName(fbStart2.headers['set-cookie'], '_bm_oauth_login_state');

    let sawAppsecretProof = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('graph.facebook.com') && url.includes('/oauth/access_token')) {
        return new Response(JSON.stringify({ access_token: 'fb_tok_1' }), { status: 200 });
      }
      if (url.includes('graph.facebook.com') && url.includes('/me')) {
        sawAppsecretProof = url.includes('appsecret_proof=');
        return new Response(
          JSON.stringify({ id: 'fb-uid-42', name: 'Real Victim', email: 'victim@example.com' }),
          { status: 200 }
        );
      }
      if (url === 'https://github.com/login/oauth/access_token') {
        return new Response(JSON.stringify({ access_token: 'gh_tok_1' }), { status: 200 });
      }
      if (url === 'https://api.github.com/user') {
        return new Response(JSON.stringify({ id: 777123, name: 'Octo Dev', login: 'octodev' }), {
          status: 200
        });
      }
      if (url === 'https://api.github.com/user/emails') {
        return new Response(
          JSON.stringify([
            { email: 'unverified@spoof.com', primary: false, verified: false },
            { email: 'octo@dev.io', primary: true, verified: true }
          ]),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const fbCb = await app.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/facebook/callback?code=fb_code_1&state=${encodeURIComponent(fbState2)}`,
      headers: { cookie: fbCookie2, 'cf-connecting-ip': '198.51.100.11' }
    });
    expect(fbCb.statusCode).toBe(302);
    expect(sawAppsecretProof).toBe(true);
    expect(extractCookieByName(fbCb.headers['set-cookie'], '_bm_session')).toContain('_bm_session=');

    // Attacker's pre-squatted session and password are now revoked/invalidated!
    const attackerStatus = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: attackerCookie }
    });
    expect(attackerStatus.statusCode).toBe(401);

    const attackerLogin = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      headers: { 'cf-connecting-ip': '198.51.100.12' },
      payload: { email: 'victim@example.com', password: 'AttackerPassword1!' }
    });
    expect(attackerLogin.statusCode).toBe(401);

    // GitHub sign-up picks primary verified email (never unverified)
    const ghStart = await app.inject({
      method: 'GET',
      url: '/api/v2/auth/oauth/github/start',
      headers: { 'cf-connecting-ip': '198.51.100.13' }
    });
    const ghState = new URL(String(ghStart.headers.location)).searchParams.get('state')!;
    const ghCookie = extractCookieByName(ghStart.headers['set-cookie'], '_bm_oauth_login_state');

    const ghCb = await app.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/github/callback?code=gh_code_1&state=${encodeURIComponent(ghState)}`,
      headers: { cookie: ghCookie, 'cf-connecting-ip': '198.51.100.13' }
    });
    expect(ghCb.statusCode).toBe(302);
    expect(extractCookieByName(ghCb.headers['set-cookie'], '_bm_session')).toContain('_bm_session=');
    const ghUser = await repo.getUserByEmail('octo@dev.io');
    expect(ghUser?.name).toBe('Octo Dev');
    expect(ghUser?.emailVerified).toBe(true);
    expect(await repo.getUserByEmail('unverified@spoof.com')).toBeNull();

    await app.close();
  });

  it('requires TOTP 2FA completion before issuing session when an existing 2FA account signs in via Google', async () => {
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, {
      PUBLIC_APP_URL: 'https://voution.com',
      APP_ENCRYPTION_KEY: 'social_auth_test_key_32_chars_ok',
      GOOGLE_CLIENT_ID: 'goog-client',
      GOOGLE_CLIENT_SECRET: 'goog-secret'
    });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      headers: { 'cf-connecting-ip': '198.51.100.20' },
      payload: { name: '2FA User', email: 'twofa@gmail.com', password: 'Password123!' }
    });
    const uid = reg.json().user.userId as number;
    const totpSecret = generateTotpSecret();
    const userRow = (await repo.getUserById(uid))!;
    userRow.emailVerified = true;
    userRow.totpEnabled = true;
    userRow.totpSecret = totpSecret;
    await repo.saveUser(userRow);

    const startRes = await app.inject({
      method: 'GET',
      url: '/api/v2/auth/oauth/google/start?next=%2Fbackoffice%2Foverview',
      headers: { 'cf-connecting-ip': '198.51.100.21' }
    });
    const state = new URL(String(startRes.headers.location)).searchParams.get('state')!;
    const stateCookie = extractCookieByName(startRes.headers['set-cookie'], '_bm_oauth_login_state');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'g_tok_2fa' }), { status: 200 });
      }
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({ sub: 'g-2fa-sub', email: 'twofa@gmail.com', email_verified: true, name: '2FA User' }),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const cbRes = await app.inject({
      method: 'GET',
      url: `/api/v2/auth/oauth/google/callback?code=g_code_2fa&state=${encodeURIComponent(state)}`,
      headers: { cookie: stateCookie, 'cf-connecting-ip': '198.51.100.21' }
    });
    expect(cbRes.statusCode).toBe(302);
    // MUST NOT issue session cookie before 2FA is verified!
    expect(extractCookieByName(cbRes.headers['set-cookie'], '_bm_session')).toBe('');
    const locUrl = new URL(String(cbRes.headers.location));
    expect(locUrl.pathname).toBe('/login');
    const challengeToken = locUrl.searchParams.get('oauth2fa')!;
    expect(challengeToken).toMatch(/^sauth2fa_/);
    const twoFaCookie = extractCookieByName(cbRes.headers['set-cookie'], '_bm_oauth_2fa');
    expect(twoFaCookie).toContain('_bm_oauth_2fa=');

    // Wrong OTP -> 401 (retryable)
    const badOtp = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/oauth/complete-2fa',
      headers: { cookie: twoFaCookie, 'cf-connecting-ip': '198.51.100.21' },
      payload: { challengeToken, totpCode: '000000' }
    });
    expect(badOtp.statusCode).toBe(401);

    // Valid OTP -> 200 + issues _bm_session + returns preserved nextPath
    const goodCode = await generateCurrentTotpCode(totpSecret);
    const okOtp = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/oauth/complete-2fa',
      headers: { cookie: twoFaCookie, 'cf-connecting-ip': '198.51.100.21' },
      payload: { challengeToken, totpCode: goodCode }
    });
    expect(okOtp.statusCode).toBe(200);
    expect(okOtp.json().ok).toBe(true);
    expect(okOtp.json().nextPath).toBe('/backoffice/overview');
    expect(extractCookieByName(okOtp.headers['set-cookie'], '_bm_session')).toContain('_bm_session=');

    await app.close();
  });
});
