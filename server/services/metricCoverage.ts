import type { NetworkKey } from '../types.js';

export type CoverageField = 'impressions' | 'reach' | 'interactions' | 'clicks' | 'followers';

export const COVERAGE_FIELDS: CoverageField[] = ['impressions', 'reach', 'interactions', 'clicks', 'followers'];

/**
 * Channels whose connection does not import a full daily analytics series. Connecting one of them
 * proves an identity (OAuth), not a measurement, so every metric that is not listed in `imported`
 * is unavailable: it is excluded from aggregates and shown as unavailable, never as a measured zero.
 * Channels that are not listed here import their daily series as before.
 */
export const LIMITED_ANALYTICS_IMPORT: Partial<Record<NetworkKey, { imported: CoverageField[]; reason: string }>> = {
  threads: {
    imported: ['impressions', 'followers'],
    reason:
      'Threads account insights only provide dated daily views and a current follower count; reach, daily interactions and clicks are not imported.'
  },
  linkedin: {
    imported: [],
    reason:
      'LinkedIn sign-in only verifies the member profile; post and page statistics need LinkedIn Community Management API access, which is not connected.'
  },
  gmb: {
    imported: [],
    reason: 'Google Business Profile performance metrics (Business Profile Performance API) are not imported yet.'
  },
  googleAds: {
    imported: ['impressions', 'clicks', 'interactions'],
    reason:
      'Google Ads reports dated daily impressions, clicks, interactions, spend and conversions; unique reach and followers are not imported for Google Ads accounts.'
  },
  tiktokAds: {
    imported: [],
    reason:
      'TikTok Ads is authenticated against the consumer TikTok login; TikTok Business API reporting is not imported yet.'
  }
};

export function importsMetric(network: NetworkKey, field: CoverageField): boolean {
  const limited = LIMITED_ANALYTICS_IMPORT[network];
  return !limited || limited.imported.includes(field);
}

export function unavailableFields(network: NetworkKey): CoverageField[] {
  return COVERAGE_FIELDS.filter((field) => !importsMetric(network, field));
}

export function hasNoAnalyticsImport(network: NetworkKey): boolean {
  return LIMITED_ANALYTICS_IMPORT[network]?.imported.length === 0;
}

export function analyticsImportReason(network: NetworkKey): string | null {
  return LIMITED_ANALYTICS_IMPORT[network]?.reason ?? null;
}
