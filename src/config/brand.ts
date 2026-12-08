/**
 * Frontend canonical brand configuration for Voution.
 * Keeps live endpoints pointed at the active origin so domain cutover to voution.app requires zero UI rewrites.
 */
export const BRAND_NAME = 'Voution';
export const BRAND_SLUG = 'voution';
export const BRAND_TAGLINE = 'Run social media with AI. Publish only what you approve.';
export const DEFAULT_PUBLIC_URL = 'https://beeloftmetric.biz.id';
export const DEFAULT_SUPPORT_EMAIL = 'support@beeloftmetric.biz.id';
export const TARGET_DOMAIN_LABEL = 'voution.app';

export function resolveLiveOrigin(): string {
  if (typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin)) {
    return window.location.origin.startsWith('https://')
      ? window.location.origin
      : DEFAULT_PUBLIC_URL;
  }
  return DEFAULT_PUBLIC_URL;
}
