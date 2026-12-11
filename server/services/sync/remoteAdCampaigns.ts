import { fetchWithTimeout } from '../../security/authGuard.js';
import type { EdgeEnv, PlatformRepository } from '../../types.js';
import {
  ensureFreshOAuthCredential,
  getMetaCurrencyOffset,
  metaGraphUrl
} from '../socialTransport.js';

export function isImportedAdCampaign(campaign: {
  id: string;
  source?: 'imported' | 'local';
  externalId?: string;
}): boolean {
  if (campaign.source === 'imported') return true;
  if (campaign.source === 'local') return false;
  if (campaign.externalId) return true;
  return /^(meta|google|tiktok)-/i.test(campaign.id);
}

export function getProviderManageUrl(platform: 'metaAds' | 'googleAds' | 'tiktokAds'): string {
  if (platform === 'metaAds') return 'https://adsmanager.facebook.com/adsmanager/manage/campaigns';
  if (platform === 'googleAds') return 'https://ads.google.com/';
  return 'https://ads.tiktok.com/';
}

export async function reconcileRemoteAdCampaignState(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  blogId: number;
  campaign: {
    id: string;
    platform: 'metaAds' | 'googleAds' | 'tiktokAds';
    externalId?: string;
    currency?: string;
  };
}): Promise<{ status?: 'ACTIVE' | 'PAUSED'; dailyBudget?: number; currency?: string; currencyOffset?: number } | null> {
  if (params.campaign.platform !== 'metaAds') return null;
  const remoteId =
    params.campaign.externalId ||
    params.campaign.id.replace(/^meta-\d+-/i, '').replace(/^meta-/i, '');
  if (!remoteId) return null;
  const storedCred = await params.repo.getOAuthCredential(params.blogId, 'metaAds');
  if (!storedCred?.accessToken || storedCred.accessToken.startsWith('public:') || storedCred.accessToken.startsWith('apikey:')) {
    return null;
  }
  const cred = await ensureFreshOAuthCredential({ repo: params.repo, env: params.env, cred: storedCred });
  let resolvedCurrency = params.campaign.currency?.trim().toUpperCase() || '';
  if (!resolvedCurrency && cred.accountId) {
    const accRes = await fetchWithTimeout(
      metaGraphUrl(`${encodeURIComponent(cred.accountId)}?fields=currency&access_token=${encodeURIComponent(cred.accessToken)}`, params.env)
    ).catch(() => null);
    if (accRes?.ok) {
      const acc = (await accRes.json().catch(() => ({}))) as { currency?: string };
      if (acc.currency?.trim()) resolvedCurrency = acc.currency.trim().toUpperCase();
    }
  }
  const offset = resolvedCurrency ? getMetaCurrencyOffset(resolvedCurrency) : undefined;
  const campaignUrl = metaGraphUrl(encodeURIComponent(remoteId), params.env);
  const res = await fetchWithTimeout(
    `${campaignUrl}?fields=id,status,effective_status,daily_budget&access_token=${encodeURIComponent(cred.accessToken)}`
  ).catch(() => null);
  if (!res?.ok) return null;
  const live = (await res.json().catch(() => ({}))) as {
    status?: string;
    effective_status?: string;
    daily_budget?: string | number;
  };
  const liveStatusRaw = (live.status || live.effective_status || '').toUpperCase();
  const status = liveStatusRaw === 'ACTIVE' || liveStatusRaw === 'PAUSED' ? liveStatusRaw : undefined;
  const liveBudgetRaw = Number(live.daily_budget);
  const dailyBudget =
    offset !== undefined && Number.isFinite(liveBudgetRaw) && liveBudgetRaw > 0
      ? offset === 1
        ? Math.round(liveBudgetRaw)
        : Number((liveBudgetRaw / offset).toFixed(2))
      : undefined;
  return {
    status,
    dailyBudget,
    currency: resolvedCurrency || undefined,
    currencyOffset: offset
  };
}

export async function updateRemoteAdCampaign(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  blogId: number;
  campaign: {
    id: string;
    platform: 'metaAds' | 'googleAds' | 'tiktokAds';
    externalId?: string;
    status: 'ACTIVE' | 'PAUSED';
    dailyBudget: number;
    currency?: string;
    currencyOffset?: number;
  };
  nextStatus?: 'ACTIVE' | 'PAUSED';
  nextDailyBudget?: number;
}): Promise<
  | {
      ok: true;
      confirmedStatus?: 'ACTIVE' | 'PAUSED';
      confirmedDailyBudget?: number;
      confirmedCurrency?: string;
      confirmedCurrencyOffset?: number;
      providerDetail: string;
    }
  | {
      ok: false;
      status: 400 | 409 | 502 | 503;
      code: string;
      error: string;
      providerManageUrl: string;
      /** True ONLY when no remote mutation POST was attempted or Meta explicitly rejected it without mutating state. */
      confirmedNoWrite: boolean;
    }
> {
  const manageUrl = getProviderManageUrl(params.campaign.platform);

  if (params.campaign.platform !== 'metaAds') {
    return {
      ok: false,
      status: 409,
      code: 'REMOTE_CAMPAIGN_READ_ONLY',
      error: `Imported ${params.campaign.platform} campaigns are read-only in Voution. Manage live status directly in the ad platform so local status never diverges from live spend.`,
      providerManageUrl: manageUrl,
      confirmedNoWrite: true
    };
  }

  const remoteId =
    params.campaign.externalId ||
    params.campaign.id.replace(/^meta-\d+-/i, '').replace(/^meta-/i, '');
  if (!remoteId) {
    return {
      ok: false,
      status: 400,
      code: 'MISSING_REMOTE_CAMPAIGN_ID',
      error: 'Imported Meta campaign is missing its remote Meta campaign ID.',
      providerManageUrl: manageUrl,
      confirmedNoWrite: true
    };
  }

  let storedCred;
  try {
    storedCred = await params.repo.getOAuthCredential(params.blogId, 'metaAds');
  } catch (err) {
    return {
      ok: false,
      status: 503,
      code: 'CREDENTIAL_READ_FAILED',
      error:
        err instanceof Error
          ? `Could not read Meta Ads credential before updating campaign (${err.message}).`
          : 'Could not read Meta Ads credential before updating campaign.',
      providerManageUrl: manageUrl,
      confirmedNoWrite: true
    };
  }
  if (
    !storedCred?.accessToken ||
    storedCred.accessToken.startsWith('public:') ||
    storedCred.accessToken.startsWith('apikey:')
  ) {
    return {
      ok: false,
      status: 409,
      code: 'PROVIDER_AUTH_REQUIRED',
      error: 'Connect Meta Ads with write permissions before pausing or resuming an imported campaign.',
      providerManageUrl: manageUrl,
      confirmedNoWrite: true
    };
  }

  let cred;
  try {
    cred = await ensureFreshOAuthCredential({
      repo: params.repo,
      env: params.env,
      cred: storedCred
    });
  } catch (err) {
    return {
      ok: false,
      status: 503,
      code: 'CREDENTIAL_REFRESH_FAILED',
      error:
        err instanceof Error
          ? `Could not refresh Meta Ads credential before updating campaign (${err.message}).`
          : 'Could not refresh Meta Ads credential before updating campaign.',
      providerManageUrl: manageUrl,
      confirmedNoWrite: true
    };
  }

  const payload: Record<string, unknown> = {
    access_token: cred.accessToken
  };
  const hasStatusUpdate = params.nextStatus === 'ACTIVE' || params.nextStatus === 'PAUSED';
  const hasBudgetUpdate = typeof params.nextDailyBudget === 'number' && params.nextDailyBudget > 0;

  let resolvedCurrency = params.campaign.currency?.trim().toUpperCase() || '';
  if (hasBudgetUpdate && !resolvedCurrency) {
    if (cred.accountId) {
      const accRes = await fetchWithTimeout(
        metaGraphUrl(
          `${encodeURIComponent(cred.accountId)}?fields=currency&access_token=${encodeURIComponent(cred.accessToken)}`,
          params.env
        )
      ).catch(() => null);
      if (accRes?.ok) {
        const acc = (await accRes.json().catch(() => ({}))) as { currency?: string };
        if (typeof acc.currency === 'string' && acc.currency.trim()) {
          resolvedCurrency = acc.currency.trim().toUpperCase();
        }
      }
    }
    if (!resolvedCurrency) {
      return {
        ok: false,
        status: 503,
        code: 'AD_ACCOUNT_CURRENCY_UNVERIFIED',
        error:
          'Could not verify the Meta ad account currency before submitting the budget change. Daily budget was NOT changed; please retry once Meta responds.',
        providerManageUrl: manageUrl,
        confirmedNoWrite: true
      };
    }
  }
  const offset = resolvedCurrency ? getMetaCurrencyOffset(resolvedCurrency) : undefined;

  if (hasStatusUpdate) payload.status = params.nextStatus;
  if (hasBudgetUpdate) {
    payload.daily_budget = Math.round(params.nextDailyBudget! * offset!);
  }

  const campaignUrl = metaGraphUrl(encodeURIComponent(remoteId), params.env);

  try {
    const res = await fetchWithTimeout(campaignUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const body = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      error?: { message?: string };
    };
    if (!res.ok || body.success === false) {
      // Only treat as confirmed no-write when Meta explicitly returned a structured error or
      // success=false; a bodyless 502 leaves write state ambiguous and holds approval for reconciliation.
      const explicitRejection = body.error !== undefined || body.success === false;
      return {
        ok: false,
        status: 502,
        code: 'PROVIDER_UPDATE_REJECTED',
        error:
          body.error?.message ||
          `Meta Ads rejected campaign update (HTTP ${res.status}). Campaign status was NOT changed locally.`,
        providerManageUrl: manageUrl,
        confirmedNoWrite: explicitRejection
      };
    }

    if (body.success === true) {
      return {
        ok: true,
        ...(hasStatusUpdate ? { confirmedStatus: params.nextStatus } : {}),
        ...(hasBudgetUpdate ? { confirmedDailyBudget: params.nextDailyBudget } : {}),
        ...(resolvedCurrency ? { confirmedCurrency: resolvedCurrency } : {}),
        ...(offset !== undefined ? { confirmedCurrencyOffset: offset } : {}),
        providerDetail: `Confirmed by Meta Graph API for campaign ${remoteId}`
      };
    }

    const reconcileRes = await fetchWithTimeout(
      `${campaignUrl}?fields=id,status,effective_status,daily_budget&access_token=${encodeURIComponent(cred.accessToken)}`
    ).catch(() => null);
    if (reconcileRes?.ok) {
      const live = (await reconcileRes.json().catch(() => ({}))) as {
        id?: string;
        status?: string;
        effective_status?: string;
        daily_budget?: string | number;
      };
      const liveStatusRaw = (live.status || live.effective_status || '').toUpperCase();
      const statusConfirmed =
        !hasStatusUpdate || liveStatusRaw === 'ACTIVE' || liveStatusRaw === 'PAUSED';
      const liveBudgetRaw = Number(live.daily_budget);
      const reconciledBudget =
        offset !== undefined && Number.isFinite(liveBudgetRaw) && liveBudgetRaw > 0
          ? offset === 1
            ? Math.round(liveBudgetRaw)
            : Number((liveBudgetRaw / offset).toFixed(2))
          : undefined;
      const budgetConfirmed = !hasBudgetUpdate || reconciledBudget !== undefined;

      if (!budgetConfirmed) {
        return {
          ok: false,
          status: 502,
          code: 'PROVIDER_BUDGET_UNCONFIRMED',
          error:
            'Meta Ads returned an ambiguous response and read-back did not include daily_budget. Reconcile live campaign state and obtain a new approval only if another update is required.',
          providerManageUrl: manageUrl,
          confirmedNoWrite: false
        };
      }

      if (statusConfirmed && (hasStatusUpdate || hasBudgetUpdate)) {
        return {
          ok: true,
          ...(hasStatusUpdate && (liveStatusRaw === 'ACTIVE' || liveStatusRaw === 'PAUSED')
            ? { confirmedStatus: liveStatusRaw }
            : {}),
          ...(hasBudgetUpdate && reconciledBudget !== undefined
            ? { confirmedDailyBudget: reconciledBudget }
            : {}),
          ...(resolvedCurrency ? { confirmedCurrency: resolvedCurrency } : {}),
          ...(offset !== undefined ? { confirmedCurrencyOffset: offset } : {}),
          providerDetail: 'Reconciled live Meta Ads state after ambiguous write response'
        };
      }
    }

    return {
      ok: false,
      status: 502,
      code: 'PROVIDER_AMBIGUOUS_RESPONSE',
      error:
        'Meta Ads returned an ambiguous response without explicit confirmation and live state reconciliation failed. Local status was NOT changed.',
      providerManageUrl: manageUrl,
      confirmedNoWrite: false
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'PROVIDER_UNREACHABLE',
      error:
        err instanceof Error
          ? `Could not reach Meta Ads to confirm update (${err.message}). Campaign status was NOT changed locally.`
          : 'Could not reach Meta Ads to confirm update. Campaign status was NOT changed locally.',
      providerManageUrl: manageUrl,
      confirmedNoWrite: false
    };
  }
}

/**
 * Exact pre-dispatch reservation detail strings. They are written BEFORE the provider call, so on
 * their own they do NOT prove that no upstream write happened (the call may be in flight, or the
 * attempt may have been interrupted). A human operator release additionally requires a matching
 * entry in the confirmed no-write ledger below; executed or ambiguous outcomes are never releasable.
 */
export const RELEASABLE_RESERVATION_DETAILS = new Set<string>([
  'Reserved for REST ad campaign update.',
  'Reserved for MCP ad campaign update.',
  'Reserved for REST inbox reply dispatch.',
  'Reserved for MCP inbox reply dispatch.'
]);

export interface PendingNoWriteApprovalRelease {
  claimIso: string;
  reservationDetail: string;
  opToken?: string;
}

/**
 * Bounded process-local ledger recording ONLY confirmed no-write approval reservations whose
 * storage release save failed transiently, keyed by `${ownerUserId}:${taskId}`.
 * Ambiguous outcomes are NEVER recorded here so they always stay held for reconciliation.
 * This copy serves the same-process automatic recovery on retry; the operator release also reads
 * the durable copy written by `persistPendingNoWriteApprovalRelease`.
 */
const pendingNoWriteApprovalReleases = new Map<string, PendingNoWriteApprovalRelease>();
const MAX_PENDING_NOWRITE_RELEASES = 512;

export function recordPendingNoWriteApprovalRelease(
  ownerUserId: number,
  taskId: string,
  record: PendingNoWriteApprovalRelease
): void {
  const key = `${ownerUserId}:${taskId}`;
  pendingNoWriteApprovalReleases.delete(key);
  pendingNoWriteApprovalReleases.set(key, { ...record });
  if (pendingNoWriteApprovalReleases.size > MAX_PENDING_NOWRITE_RELEASES) {
    const oldest = pendingNoWriteApprovalReleases.keys().next().value;
    if (oldest) pendingNoWriteApprovalReleases.delete(oldest);
  }
}

export function getPendingNoWriteApprovalRelease(
  ownerUserId: number,
  taskId: string
): PendingNoWriteApprovalRelease | undefined {
  return pendingNoWriteApprovalReleases.get(`${ownerUserId}:${taskId}`);
}

export function clearPendingNoWriteApprovalRelease(ownerUserId: number, taskId: string): void {
  pendingNoWriteApprovalReleases.delete(`${ownerUserId}:${taskId}`);
}

/** Storage surface used for the durable copy of a confirmed no-write record. */
export interface NoWriteReleaseStore {
  recordApprovalNoWriteRelease(record: {
    ownerUserId: number;
    taskId: string;
    claimIso: string;
    reservationDetail: string;
    opToken?: string;
    createdAt: string;
  }): Promise<void>;
  getApprovalNoWriteRelease(
    ownerUserId: number,
    taskId: string
  ): Promise<{ claimIso: string; reservationDetail: string; opToken?: string } | null>;
  deleteApprovalNoWriteRelease(ownerUserId: number, taskId: string): Promise<void>;
}

/**
 * Records a confirmed no-write outcome in the process-local ledger AND in the repository, so an
 * operator release still works after a restart or on another instance. The durable write is a
 * small standalone statement (not the workspace save that just failed) and is retried briefly.
 * Returns whether the durable copy was stored; when it was not, only this process holds the record.
 * Call ONLY for confirmed no-write outcomes; ambiguous outcomes must never be recorded.
 */
export async function persistPendingNoWriteApprovalRelease(
  store: NoWriteReleaseStore,
  ownerUserId: number,
  taskId: string,
  record: PendingNoWriteApprovalRelease
): Promise<boolean> {
  recordPendingNoWriteApprovalRelease(ownerUserId, taskId, record);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await store.recordApprovalNoWriteRelease({
        ownerUserId,
        taskId,
        claimIso: record.claimIso,
        reservationDetail: record.reservationDetail,
        ...(record.opToken ? { opToken: record.opToken } : {}),
        createdAt: new Date().toISOString()
      });
      return true;
    } catch {
      if (attempt < 2) await new Promise((r) => setTimeout(r, 30 * (attempt + 1)));
    }
  }
  return false;
}

/**
 * Reads the durable confirmed no-write record for one task. Any storage error yields `undefined`,
 * so the caller keeps refusing (fail closed).
 */
export async function loadDurableNoWriteApprovalRelease(
  store: NoWriteReleaseStore,
  ownerUserId: number,
  taskId: string
): Promise<PendingNoWriteApprovalRelease | undefined> {
  try {
    const row = await store.getApprovalNoWriteRelease(ownerUserId, taskId);
    if (!row) return undefined;
    return {
      claimIso: row.claimIso,
      reservationDetail: row.reservationDetail,
      ...(row.opToken ? { opToken: row.opToken } : {})
    };
  } catch {
    return undefined;
  }
}

/**
 * Drops both copies of a record once its reservation was released or re-claimed. A durable row
 * that could not be deleted is harmless: it only matches the exact claim time, marker and
 * operation token of the attempt it was written for.
 */
export async function clearDurableNoWriteApprovalRelease(
  store: NoWriteReleaseStore,
  ownerUserId: number,
  taskId: string
): Promise<void> {
  clearPendingNoWriteApprovalRelease(ownerUserId, taskId);
  try {
    await store.deleteApprovalNoWriteRelease(ownerUserId, taskId);
  } catch {
    // Best effort; see above.
  }
}

/** True when `record` is evidence for exactly the attempt that still holds `task`'s reservation. */
export function noWriteRecordMatchesReservation(
  record: PendingNoWriteApprovalRelease | undefined,
  task: { consumedAt?: string; executionDetail?: string; pendingOpToken?: string }
): boolean {
  return Boolean(
    record &&
      task.consumedAt &&
      record.claimIso === task.consumedAt &&
      record.reservationDetail === task.executionDetail &&
      (!task.pendingOpToken || record.opToken === task.pendingOpToken)
  );
}

/** Response text for APPROVAL_RELEASE_PENDING, depending on whether the record was stored durably. */
export function approvalReleasePendingMessage(subject: string, durable: boolean): string {
  return durable
    ? `${subject}, but releasing the approval reservation failed transiently. Retry once storage recovers; a signed-in human operator can also release it via PATCH /api/v2/tasks/:id with releaseUnfinishedReservation=true. The no-write record is stored durably, so the operator release also works after a restart or on another instance.`
    : `${subject}, but releasing the approval reservation failed transiently and the no-write record could not be stored durably. Retry on this instance once storage recovers; a human operator can also release it on this instance via PATCH /api/v2/tasks/:id with releaseUnfinishedReservation=true. After a restart the reservation stays held; request a fresh approval.`;
}

export function recordPendingNoWriteAdRelease(
  ownerUserId: number,
  taskId: string,
  claimIso: string,
  options?: { opToken?: string; reservationDetail?: string }
): void {
  recordPendingNoWriteApprovalRelease(ownerUserId, taskId, {
    claimIso,
    reservationDetail: options?.reservationDetail ?? 'Reserved for REST ad campaign update.',
    ...(options?.opToken ? { opToken: options.opToken } : {})
  });
}

export function getPendingNoWriteAdReleaseClaim(ownerUserId: number, taskId: string): string | undefined {
  return pendingNoWriteApprovalReleases.get(`${ownerUserId}:${taskId}`)?.claimIso;
}

export function clearPendingNoWriteAdRelease(ownerUserId: number, taskId: string): void {
  clearPendingNoWriteApprovalRelease(ownerUserId, taskId);
}
