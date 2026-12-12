import type { BeeloftDatabase, NetworkKey } from '../../types.js';
import { upsertTopPosts } from '../socialTransport.js';

/**
 * Merges ONLY synced channel state for `(blogId, touchedNetworks)` from an isolated scratch
 * workspace into the authoritative target workspace inside an atomic user mutation, so concurrent
 * Planner, Inbox, and Settings edits are never overwritten.
 */
export function mergeSyncedBrandState(
  targetWorkspace: BeeloftDatabase,
  syncedWorkspace: BeeloftDatabase,
  blogId: number,
  touchedNetworks: NetworkKey[],
  originalCampaigns?: BeeloftDatabase['adCampaigns']
): void {
  const touched = new Set<NetworkKey>(touchedNetworks);
  if (touched.size === 0) return;

  const targetBrand = targetWorkspace.brands.find((b) => b.blogId === blogId && !b.deleted);
  const sourceBrand = syncedWorkspace.brands.find((b) => b.blogId === blogId);
  if (targetBrand && sourceBrand) {
    for (const net of touched) {
      const srcConn = sourceBrand.connections[net];
      const dstConn = targetBrand.connections[net];
      if (!srcConn || !dstConn) continue;
      dstConn.verified = srcConn.verified;
      dstConn.authMode = srcConn.authMode;
      dstConn.lastSync = srcConn.lastSync;
      if (srcConn.accountHandle) dstConn.accountHandle = srcConn.accountHandle;
      if (srcConn.accountId) dstConn.accountId = srcConn.accountId;
    }
  }

  // Replace metricsSeries rows belonging to (blogId, touchedNetworks) while leaving all other brands/channels untouched.
  const blogKey = String(blogId);
  const srcSeries = syncedWorkspace.metricsSeries?.[blogKey];
  if (srcSeries) {
    targetWorkspace.metricsSeries ??= {};
    targetWorkspace.metricsSeries[blogKey] ??= {};
    for (const net of touched) {
      if (srcSeries[net]) {
        targetWorkspace.metricsSeries[blogKey][net] = srcSeries[net];
      }
    }
  }

  // Merge synced topPosts via upsertTopPosts so concurrent planner receipts stay intact.
  const syncedPosts = syncedWorkspace.topPosts.filter(
    (row) => row.blogId === blogId && touched.has(row.network)
  );
  if (syncedPosts.length > 0) upsertTopPosts(targetWorkspace, syncedPosts);

  // Copy updated metricSnapshots for (blogId, touchedNetworks).
  const srcBrandSnaps = syncedWorkspace.metricSnapshots?.[blogKey];
  if (srcBrandSnaps) {
    targetWorkspace.metricSnapshots ??= {};
    targetWorkspace.metricSnapshots[blogKey] ??= {};
    for (const net of touched) {
      if (srcBrandSnaps[net]) {
        targetWorkspace.metricSnapshots[blogKey][net] = srcBrandSnaps[net];
      }
    }
  }

  // Merge ad campaigns for any touched ad networks.
  const adPlatforms = new Set<'metaAds' | 'googleAds' | 'tiktokAds'>();
  if (touched.has('metaAds')) adPlatforms.add('metaAds');
  if (touched.has('googleAds')) adPlatforms.add('googleAds');
  if (touched.has('tiktokAds')) adPlatforms.add('tiktokAds');
  if (adPlatforms.size > 0) {
    const baseline = new Map(originalCampaigns?.filter((c) => c.blogId === blogId).map((c) => [c.id, c]));
    const liveMeta = new Map(targetWorkspace.adCampaigns
      .filter((c) => c.blogId === blogId && c.platform === 'metaAds')
      .map((c) => [c.id, c]));
    targetWorkspace.adCampaigns = targetWorkspace.adCampaigns.filter(
      (c) => !(c.blogId === blogId && adPlatforms.has(c.platform))
    );
    const syncedAds = syncedWorkspace.adCampaigns.filter(
      (c) => c.blogId === blogId && adPlatforms.has(c.platform)
    );
    for (const synced of syncedAds) {
      const live = synced.platform === 'metaAds' ? liveMeta.get(synced.id) : undefined;
      if (!live) {
        targetWorkspace.adCampaigns.push(synced);
        continue;
      }
      liveMeta.delete(synced.id);
      // A failed insights request leaves the scratch copy at its previous observation.
      if (!synced.metricsAsOf || synced.metricsAsOf <= (live.metricsAsOf ?? '')) {
        targetWorkspace.adCampaigns.push(live);
        continue;
      }
      const before = baseline.get(live.id);
      const statusCurrent = synced.statusOpGeneration === live.statusOpGeneration && !live.activeStatusOps?.length &&
        (!originalCampaigns || before?.status === live.status);
      const budgetCurrent = synced.budgetOpGeneration === live.budgetOpGeneration && !live.activeBudgetOps?.length &&
        (!originalCampaigns || before?.dailyBudget === live.dailyBudget);
      targetWorkspace.adCampaigns.push({
        ...synced,
        status: statusCurrent ? synced.status : live.status,
        dailyBudget: budgetCurrent ? synced.dailyBudget : live.dailyBudget,
        statusOpGeneration: live.statusOpGeneration,
        budgetOpGeneration: live.budgetOpGeneration,
        activeStatusOps: live.activeStatusOps,
        activeBudgetOps: live.activeBudgetOps,
        statusOverlapDetected: live.statusOverlapDetected,
        budgetOverlapDetected: live.budgetOverlapDetected
      });
    }
    if (adPlatforms.has('metaAds')) targetWorkspace.adCampaigns.push(...liveMeta.values());
  }
}
