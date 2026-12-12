import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildBrowserTestApp as buildApp,
  installVerificationTokenCapture,
  verifyAndIssueTestApiToken
} from './testBrowserApp.js';
installVerificationTokenCapture();
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';

function extractCookie(raw: string | string[] | undefined): string {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((c) => c.split(';')[0]).join('; ');
}

function makePkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');
  return { verifier, challenge };
}

describe('Phase 4: Remote MCP OAuth 2.1 + PKCE (S256) + Dynamic Client Registration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn().catch(() => {});
    }
  });

  async function setupTestApp() {
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, {
      PUBLIC_APP_URL: 'https://beeloftmetric.biz.id',
      APP_ENCRYPTION_KEY: 'phase4_oauth21_signing_secret_32_chars_ok'
    });
    cleanups.push(() => app.close());

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'OAuth Owner', email: 'oauth-p4@voution.app', password: 'StrongPassword99!' }
    });
    const cookie = extractCookie(reg.headers['set-cookie']);
    const status = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
    const brand1Id = status.json().brands[0].blogId as number;

    // Create a second brand to test per-brand OAuth grant restriction
    const b2 = await app.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: { cookie },
      payload: { name: 'Second Studio Brand', timezone: 'Asia/Jakarta', currency: 'IDR' }
    });
    const brand2Id = (b2.json().data?.blogId ?? b2.json().blogId) as number;

    const staticApiToken = await verifyAndIssueTestApiToken({
      app,
      cookie,
      email: 'oauth-p4@voution.app',
      password: 'StrongPassword99!'
    });

    return { app, repo, cookie, brand1Id, brand2Id, staticApiToken };
  }

  it('serves RFC 9728, RFC 8414, CORS wildcard, 401 WWW-Authenticate discovery, and preserves 18 MCP tools', async () => {
    const { app } = await setupTestApp();

    const prm = await app.inject({
      method: 'GET',
      url: '/.well-known/oauth-protected-resource',
      headers: { origin: 'https://claude.ai' }
    });
    expect(prm.statusCode).toBe(200);
    expect(prm.headers['access-control-allow-origin']).toBe('*');
    expect(prm.json()).toMatchObject({
      resource: 'https://beeloftmetric.biz.id/mcp',
      authorization_servers: ['https://beeloftmetric.biz.id'],
      bearer_methods_supported: ['header']
    });
    expect(prm.json().scopes_supported).toContain('mcp:brands:read');
    expect(prm.json().scopes_supported).toContain('mcp:planner:publish');

    const prmMcp = await app.inject({ method: 'GET', url: '/.well-known/oauth-protected-resource/mcp' });
    expect(prmMcp.statusCode).toBe(200);
    expect(prmMcp.json().resource).toBe('https://beeloftmetric.biz.id/mcp');

    const asm = await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' });
    expect(asm.statusCode).toBe(200);
    expect(asm.json()).toMatchObject({
      issuer: 'https://beeloftmetric.biz.id',
      authorization_endpoint: 'https://beeloftmetric.biz.id/oauth/authorize',
      token_endpoint: 'https://beeloftmetric.biz.id/oauth/token',
      registration_endpoint: 'https://beeloftmetric.biz.id/oauth/register',
      revocation_endpoint: 'https://beeloftmetric.biz.id/oauth/revoke',
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code', 'refresh_token']
    });

    const oidc = await app.inject({ method: 'GET', url: '/.well-known/openid-configuration' });
    expect(oidc.statusCode).toBe(200);
    expect(oidc.json().issuer).toBe('https://beeloftmetric.biz.id');

    const mcpInfo = await app.inject({ method: 'GET', url: '/mcp' });
    expect(mcpInfo.statusCode).toBe(200);
    expect(mcpInfo.json().server.name).toBe('voution');
    expect(mcpInfo.json().toolsCount).toBe(18);
    expect(mcpInfo.json().auth.oauth2.pkce).toBe('S256');

    const unauth = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers['www-authenticate']).toContain(
      'resource_metadata="https://beeloftmetric.biz.id/.well-known/oauth-protected-resource"'
    );
  });

  it('enforces strict redirect_uri allowlisting on RFC 7591 DCR and supports confidential client_secret_basic', async () => {
    const { app, cookie } = await setupTestApp();

    const unsafeUris = [
      'javascript:alert(1)',
      'http://evil.example.com/callback',
      'https://169.254.169.254/latest/meta-data',
      'https://claude.ai/callback#fragment',
      'https://claude.ai/callback/*',
      'https://user:pass@claude.ai/callback'
    ];
    for (const uri of unsafeUris) {
      const bad = await app.inject({
        method: 'POST',
        url: '/oauth/register',
        payload: { client_name: 'Bad Client', redirect_uris: [uri] }
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toBe('invalid_redirect_uri');
    }

    // Valid public HTTPS + loopback + desktop scheme
    const okPublic = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: {
        client_name: 'Claude & Cursor',
        redirect_uris: [
          'https://claude.ai/api/mcp/auth_callback',
          'http://127.0.0.1:4321/cb',
          'cursor://anysphere.cursor/oauth'
        ]
      }
    });
    expect(okPublic.statusCode).toBe(201);
    expect(okPublic.json().client_id).toMatch(/^vmc_/);
    expect(okPublic.json().client_secret).toBeUndefined();

    // Confidential client requiring HTTP Basic auth
    const okConf = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: {
        client_name: 'ChatGPT Connector',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
        token_endpoint_auth_method: 'client_secret_basic'
      }
    });
    expect(okConf.statusCode).toBe(201);
    const confId = okConf.json().client_id as string;
    const confSecret = okConf.json().client_secret as string;
    expect(confSecret).toMatch(/^bmo_cs_/);

    const pkce = makePkcePair();
    const approve = await app.inject({
      method: 'POST',
      url: '/api/v2/mcp/oauth/authorize',
      headers: { cookie },
      payload: {
        decision: 'approve',
        client_id: confId,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        scopes: ['mcp:brands:read']
      }
    });
    const code = new URL(approve.json().data.redirectUrl).searchParams.get('code')!;

    // Wrong client_secret rejected 401
    const wrongAuth = Buffer.from(`${encodeURIComponent(confId)}:wrong_secret`).toString('base64');
    const failTok = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: {
        authorization: `Basic ${wrongAuth}`,
        'content-type': 'application/x-www-form-urlencoded'
      },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: pkce.verifier,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect'
      }).toString()
    });
    expect(failTok.statusCode).toBe(401);
    expect(failTok.json().error).toBe('invalid_client');

    // Correct Basic auth succeeds
    const goodAuth = Buffer.from(`${encodeURIComponent(confId)}:${encodeURIComponent(confSecret)}`).toString('base64');
    const goodTok = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: {
        authorization: `Basic ${goodAuth}`,
        'content-type': 'application/x-www-form-urlencoded'
      },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: pkce.verifier,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect'
      }).toString()
    });
    expect(goodTok.statusCode).toBe(200);
    expect(goodTok.json().access_token).toMatch(/^bmo_at_/);
  });

  it('completes OAuth 2.1 PKCE flow, enforces scope + brand restriction, preserves 6-gate human approval, and enforces replay/reuse/revocation', async () => {
    const { app, cookie, brand1Id, brand2Id, staticApiToken } = await setupTestApp();
    expect(brand2Id).toBeGreaterThan(0);

    const dcr = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: {
        client_name: 'Claude Remote',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback']
      }
    });
    const clientId = dcr.json().client_id as string;
    const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
    const pkce = makePkcePair();

    // 1. Tampered client_id / mismatched redirect_uri -> 400 (NEVER open redirect)
    const badClient = await app.inject({
      method: 'GET',
      url: `/oauth/authorize?response_type=code&client_id=vmc_tampered.bad&redirect_uri=${encodeURIComponent('https://evil.com')}&code_challenge=${pkce.challenge}&code_challenge_method=S256`
    });
    expect(badClient.statusCode).toBe(400);

    const badRedir = await app.inject({
      method: 'GET',
      url: `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent('https://evil.com/cb')}&code_challenge=${pkce.challenge}&code_challenge_method=S256`
    });
    expect(badRedir.statusCode).toBe(400);

    // 2. PKCE plain rejected cleanly
    const plainPkce = await app.inject({
      method: 'GET',
      url: `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${pkce.challenge}&code_challenge_method=plain&state=st_plain`
    });
    expect(plainPkce.statusCode).toBe(302);
    expect(plainPkce.headers.location).toContain('error=invalid_request');
    expect(plainPkce.headers.location).toContain('state=st_plain');

    // 3. Valid GET /oauth/authorize -> 302 to Vue SPA /oauth/consent
    const startAuth = await app.inject({
      method: 'GET',
      url: `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${pkce.challenge}&code_challenge_method=S256&state=st_xyz&scope=mcp:brands:read`
    });
    expect(startAuth.statusCode).toBe(302);
    expect(String(startAuth.headers.location)).toContain('/oauth/consent?');

    // 4. Static API token CANNOT approve OAuth 2.1 consent (403 HUMAN_SESSION_REQUIRED)
    if (staticApiToken) {
      const selfAuth = await app.inject({
        method: 'POST',
        url: '/api/v2/mcp/oauth/authorize',
        headers: { authorization: `Bearer ${staticApiToken}` },
        payload: {
          decision: 'approve',
          client_id: clientId,
          redirect_uri: redirectUri,
          code_challenge: pkce.challenge,
          code_challenge_method: 'S256',
          scopes: ['mcp:brands:read']
        }
      });
      expect(selfAuth.statusCode).toBe(403);
      expect(selfAuth.json().code).toBe('HUMAN_SESSION_REQUIRED');
    }

    // 5. Deny redirects back with error=access_denied
    const denyRes = await app.inject({
      method: 'POST',
      url: '/api/v2/mcp/oauth/authorize',
      headers: { cookie },
      payload: {
        decision: 'deny',
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        state: 'st_deny'
      }
    });
    expect(denyRes.statusCode).toBe(200);
    expect(denyRes.json().data.redirectUrl).toContain('error=access_denied');
    expect(denyRes.json().data.redirectUrl).toContain('state=st_deny');

    // 6. Approve narrowed grant: ONLY mcp:brands:read + ONLY brand1Id
    const approve = await app.inject({
      method: 'POST',
      url: '/api/v2/mcp/oauth/authorize',
      headers: { cookie },
      payload: {
        decision: 'approve',
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        state: 'st_xyz',
        scopes: ['mcp:brands:read'],
        allowedBrandIds: [brand1Id]
      }
    });
    expect(approve.statusCode).toBe(200);
    const cbUrl = new URL(approve.json().data.redirectUrl);
    expect(cbUrl.searchParams.get('state')).toBe('st_xyz');
    const code = cbUrl.searchParams.get('code')!;
    expect(code).toMatch(/^bmo_ac_/);

    // Wrong code_verifier rejected
    const badVerifier = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        redirect_uri: redirectUri,
        code,
        code_verifier: 'wrong_verifier_abcdefghijklmnopqrstuvwxyz_1234567890'
      }).toString()
    });
    expect(badVerifier.statusCode).toBe(400);
    expect(badVerifier.json().error).toBe('invalid_grant');

    // Valid PKCE S256 exchange via application/x-www-form-urlencoded
    const tok = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        redirect_uri: redirectUri,
        code,
        code_verifier: pkce.verifier
      }).toString()
    });
    expect(tok.statusCode).toBe(200);
    expect(tok.headers['cache-control']).toBe('no-store');
    const access1 = tok.json().access_token as string;
    const refresh1 = tok.json().refresh_token as string;
    expect(access1).toMatch(/^bmo_at_/);
    expect(refresh1).toMatch(/^bmo_rt_/);
    expect(tok.json().token_type).toBe('Bearer');
    expect(tok.json().expires_in).toBe(3600);

    // 7. MCP list_brands sees ONLY brand1Id (brand2Id filtered out by per-brand restriction!)
    const listBrands = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${access1}` },
      payload: { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'list_brands', arguments: {} } }
    });
    expect(listBrands.statusCode).toBe(200);
    const listPayload = JSON.parse(listBrands.json().result.content[0].text) as {
      brands: Array<{ blogId: number }>;
    };
    expect(listPayload.brands.map((b) => b.blogId)).toEqual([brand1Id]);

    // 8. Narrowed scope denies get_brand_summary (even though account has mcp:evolution:read!)
    const deniedScope = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${access1}` },
      payload: {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'get_brand_summary', arguments: { blogId: brand1Id } }
      }
    });
    expect(deniedScope.json().error.code).toBe(-32003);

    // 9. Unauthorized brand2Id denied cleanly
    const deniedBrand = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${access1}` },
      payload: {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'get_brand_summary', arguments: { blogId: brand2Id } }
      }
    });
    expect(deniedBrand.json().error.code).toBe(-32003);
    expect(deniedBrand.json().error.data.code).toBe('BRAND_SCOPE_DENIED');

    // 10. OAuth 2.1 access token keeps authMethod='api_token' -> cannot self-revoke/self-authorize/self-approve!
    const grantsRes = await app.inject({
      method: 'GET',
      url: '/api/v2/mcp/oauth/grants',
      headers: { cookie }
    });
    expect(grantsRes.statusCode).toBe(200);
    const grantId = grantsRes.json().data[0].id as string;

    const oauthTryDeleteGrant = await app.inject({
      method: 'DELETE',
      url: `/api/v2/mcp/oauth/grants/${grantId}`,
      headers: { authorization: `Bearer ${access1}` }
    });
    // SEC-03: OAuth 2.1 bmo_at_* tokens are restricted to /mcp and rejected (401) on REST routes
    expect(oauthTryDeleteGrant.statusCode).toBe(401);

    const staticTryDeleteGrant = await app.inject({
      method: 'DELETE',
      url: `/api/v2/mcp/oauth/grants/${grantId}`,
      headers: { authorization: `Bearer ${staticApiToken}` }
    });
    expect(staticTryDeleteGrant.statusCode).toBe(403);
    expect(staticTryDeleteGrant.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // 11. Replaying consumed authorization_code returns invalid_grant AND auto-revokes the issued grant!
    const replay = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        redirect_uri: redirectUri,
        code,
        code_verifier: pkce.verifier
      }).toString()
    });
    expect(replay.statusCode).toBe(400);
    expect(replay.json().error).toBe('invalid_grant');
    const afterReplay = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${access1}` },
      payload: { jsonrpc: '2.0', id: 13, method: 'tools/list' }
    });
    expect(afterReplay.statusCode).toBe(401);

    // 12. Fresh grant: test rotating refresh_token + rotated-token reuse detection
    const pkce2 = makePkcePair();
    const ap2 = await app.inject({
      method: 'POST',
      url: '/api/v2/mcp/oauth/authorize',
      headers: { cookie },
      payload: {
        decision: 'approve',
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: pkce2.challenge,
        code_challenge_method: 'S256',
        scopes: ['mcp:brands:read']
      }
    });
    const code2 = new URL(ap2.json().data.redirectUrl).searchParams.get('code')!;
    const tok2 = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      payload: {
        grant_type: 'authorization_code',
        client_id: clientId,
        redirect_uri: redirectUri,
        code: code2,
        code_verifier: pkce2.verifier
      }
    });
    const rOld = tok2.json().refresh_token as string;
    const aOld = tok2.json().access_token as string;

    const rot = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: rOld
      }).toString()
    });
    expect(rot.statusCode).toBe(200);
    const aNew = rot.json().access_token as string;
    const rNew = rot.json().refresh_token as string;
    expect(aNew).not.toBe(aOld);
    expect(rNew).not.toBe(rOld);

    // Old access token no longer works; new access token works
    const checkOld = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${aOld}` },
      payload: { jsonrpc: '2.0', id: 14, method: 'tools/list' }
    });
    expect(checkOld.statusCode).toBe(401);
    const checkNew = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${aNew}` },
      payload: { jsonrpc: '2.0', id: 15, method: 'tools/list' }
    });
    expect(checkNew.statusCode).toBe(200);

    // Reusing old rotated refresh token revokes the entire grant family!
    const reuse = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      payload: { grant_type: 'refresh_token', client_id: clientId, refresh_token: rOld }
    });
    expect(reuse.statusCode).toBe(400);
    expect(reuse.json().error_description).toContain('reuse detected');

    const checkRevokedFamily = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${aNew}` },
      payload: { jsonrpc: '2.0', id: 16, method: 'tools/list' }
    });
    expect(checkRevokedFamily.statusCode).toBe(401);

    // 13. RFC 7009 revocation endpoint returns 200 for both real & unknown tokens
    const pkce3 = makePkcePair();
    const ap3 = await app.inject({
      method: 'POST',
      url: '/api/v2/mcp/oauth/authorize',
      headers: { cookie },
      payload: {
        decision: 'approve',
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: pkce3.challenge,
        code_challenge_method: 'S256',
        scopes: ['mcp:brands:read']
      }
    });
    const code3 = new URL(ap3.json().data.redirectUrl).searchParams.get('code')!;
    const tok3 = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      payload: {
        grant_type: 'authorization_code',
        client_id: clientId,
        redirect_uri: redirectUri,
        code: code3,
        code_verifier: pkce3.verifier
      }
    });
    const a3 = tok3.json().access_token as string;
    const revOk = await app.inject({
      method: 'POST',
      url: '/oauth/revoke',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ token: a3 }).toString()
    });
    expect(revOk.statusCode).toBe(200);
    const revUnknown = await app.inject({
      method: 'POST',
      url: '/oauth/revoke',
      payload: { token: 'bmo_at_999.mog_unknown.000000000000000000000000' }
    });
    expect(revUnknown.statusCode).toBe(200);

    const afterRev = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${a3}` },
      payload: { jsonrpc: '2.0', id: 17, method: 'tools/list' }
    });
    expect(afterRev.statusCode).toBe(401);
  });
});
