import { afterEach, it, expect, vi } from 'vitest';
import { ensureFreshOAuthCredential } from '../services/socialTransport.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import { verifyLiveWebsiteTracker } from '../services/socialSync.js';
import * as transport from '../security/publicHttps.js';

afterEach(() => vi.restoreAllMocks());

it('rejects oversized website verification responses (#201)', async () => {
  vi.spyOn(transport, 'requestPublicHttps').mockResolvedValue(new Response(new Uint8Array(524289)));
  const result = await verifyLiveWebsiteTracker({ rawUrl: 'https://brand.example', trackingKey: 'test' });
  expect(result.reachable).toBe(false);
});

it('refreshes legacy Bluesky sessions and schedules the rotated token by JWT expiry (#225)', async () => {
  const repo = new MemoryPlatformRepository();
  const exp = Math.floor(Date.now() / 1000) + 1800;
  const accessJwt = 'hdr.' + btoa(JSON.stringify({ exp })) + '.sig';
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ accessJwt, refreshJwt: 'rotated' }));
  const fresh = await ensureFreshOAuthCredential({ repo, cred: {
    blogId: 1, userId: 1, network: 'bluesky', accessToken: 'old', refreshToken: 'refresh',
    expiresAt: null, accountId: 'a', accountHandle: 'a', updatedAt: new Date().toISOString()
  } });
  expect(fresh.expiresAt).toBe(new Date(exp * 1000).toISOString());
  expect((await repo.getOAuthCredential(1, 'bluesky'))?.refreshToken).toBe('rotated');
  await ensureFreshOAuthCredential({ repo, cred: fresh });
  expect(request).toHaveBeenCalledTimes(1);
});
