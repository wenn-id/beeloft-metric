/**
 * Frontend canonical brand configuration for Voution (https://voution.com).
 */
export const BRAND_NAME = 'Voution';
export const BRAND_SLUG = 'voution';
export const BRAND_TAGLINE = 'Run social media with AI. Publish only what you approve.';
export const DEFAULT_PUBLIC_URL = 'https://voution.com';
export const DEFAULT_SUPPORT_EMAIL = 'support@voution.com';
export const TARGET_DOMAIN_LABEL = 'voution.com';

export function resolveLiveOrigin(): string {
  if (typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin)) {
    return window.location.origin.startsWith('https://')
      ? window.location.origin
      : DEFAULT_PUBLIC_URL;
  }
  return DEFAULT_PUBLIC_URL;
}
