import type { EdgeEnv } from '../types.js';

/**
 * Single source of truth for Voution brand identity and default public URLs.
 * When cutting over to voution.app / voution.com, update PUBLIC_APP_URL in wrangler.toml,
 * EMAIL_FROM via `wrangler secret put EMAIL_FROM`, and the fallback defaults below.
 */
export const BRAND_NAME = 'Voution';
export const BRAND_SLUG = 'voution';
export const BRAND_TAGLINE = 'Run social media with AI. Publish only what you approve.';
export const DEFAULT_PUBLIC_URL = 'https://beeloftmetric.biz.id';
export const DEFAULT_FROM_EMAIL = 'no-reply@beeloftmetric.biz.id';
export const DEFAULT_SUPPORT_EMAIL = 'support@beeloftmetric.biz.id';

export function resolveBrandOrigin(env?: Pick<EdgeEnv, 'PUBLIC_APP_URL'> | null): string {
  const configured = env?.PUBLIC_APP_URL?.trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  return DEFAULT_PUBLIC_URL;
}
