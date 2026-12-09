import type { EdgeEnv } from '../types.js';

/**
 * Single source of truth for Voution brand identity and default public URLs.
 * Live production domain: https://voution.com (legacy https://beeloftmetric.biz.id 301-redirects pages).
 * DEFAULT_FROM_EMAIL remains on verified beeloftmetric.biz.id until voution.com is verified in Resend.
 */
export const BRAND_NAME = 'Voution';
export const BRAND_SLUG = 'voution';
export const BRAND_TAGLINE = 'Run social media with AI. Publish only what you approve.';
export const DEFAULT_PUBLIC_URL = 'https://voution.com';
export const DEFAULT_FROM_EMAIL = 'no-reply@beeloftmetric.biz.id';
export const DEFAULT_SUPPORT_EMAIL = 'support@voution.com';

export function resolveBrandOrigin(env?: Pick<EdgeEnv, 'PUBLIC_APP_URL'> | null): string {
  const configured = env?.PUBLIC_APP_URL?.trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  return DEFAULT_PUBLIC_URL;
}
