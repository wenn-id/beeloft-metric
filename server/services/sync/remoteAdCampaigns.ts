import { fetchWithTimeout } from '../../security/authGuard.js';
import { randomToken } from '../../security/crypto.js';
import type { AdCampaign, EdgeEnv, PlatformRepository, ReviewTask } from '../../types.js';
import { runAtomicUserMutation } from '../../storage/concurrency.js';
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
  const storedCred = await params.repo.getOAuthCredential(params.blogId, 'metaAds').catch(() => null);
  if (!storedCred?.accessToken || storedCred.accessToken.startsWith('public:') || storedCred.accessToken.startsWith('apikey:')) {
    return null;
  }
  const cred = await ensureFreshOAuthCredential({ repo: params.repo, env: params.env, cred: storedCred }).catch(() => null);
  if (!cred) return null;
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A Graph API rejection is an object carrying at least one of the documented error fields
 * (`message`, `type`, `code`, or a positive transient flag). Anything else does not
 * say the request was refused, so it must not count as proof that no write happened.
 */
function isStructuredProviderError(value: unknown): value is { message?: string; code?: number; is_transient?: boolean } {
  if (!isPlainObject(value)) return false;
  const hasMessage = typeof value.message === 'string' && value.message.trim().length > 0;
  const hasType = typeof value.type === 'string' && value.type.trim().length > 0;
  const hasCode = typeof value.code === 'number' && Number.isFinite(value.code);
  return hasMessage || hasType || hasCode || value.is_transient === true;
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
    const parsed: unknown = await res.json().catch(() => ({}));
    const body = (isPlainObject(parsed) ? parsed : {}) as {
      success?: boolean;
      error?: unknown;
    };
    if (!res.ok || body.success === false) {
      // Only treat as confirmed no-write when Meta explicitly returned a structured error or
      // success=false; a bodyless 502 leaves write state ambiguous and holds approval for reconciliation.
      // `error: null`, a bare string, an array or an empty object is not a structured rejection.
      const structuredError = isStructuredProviderError(body.error) ? body.error : undefined;
      const transient = structuredError?.is_transient === true ||
        structuredError?.code === 1 || structuredError?.code === 2;
      const explicitRejection = !transient && (structuredError !== undefined || body.success === false);
      return {
        ok: false,
        status: 502,
        code: 'PROVIDER_UPDATE_REJECTED',
        error:
          (typeof structuredError?.message === 'string' && structuredError.message) ||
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
      const statusConfirmed = !hasStatusUpdate || liveStatusRaw === params.nextStatus;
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
 * confirmed no-write record on the review task; executed or ambiguous outcomes stay held.
 */
export const RELEASABLE_RESERVATION_DETAILS = new Set<string>([
  'Reserved for REST ad campaign update.',
  'Reserved for MCP ad campaign update.',
  'Reserved for REST inbox reply dispatch.',
  'Reserved for MCP inbox reply dispatch.'
]);

type NoWriteEvidence = NonNullable<ReviewTask['noWriteEvidence']>;

function matchesReservation(task: ReviewTask, evidence: NoWriteEvidence): boolean {
  return Boolean(task.consumedAt && evidence.claimIso === task.consumedAt &&
    evidence.reservationDetail === task.executionDetail &&
    evidence.opToken === task.pendingOpToken);
}

export async function recordPendingNoWriteApprovalRelease(
  repo: PlatformRepository,
  ownerUserId: number,
  taskId: string,
  evidence: NoWriteEvidence
): Promise<boolean> {
  try {
    const saved = await runAtomicUserMutation(repo, ownerUserId, (fresh) => {
      const task = fresh.workspace.reviewTasks.find((item) => item.id === taskId);
      if (!task || !matchesReservation(task, evidence) ||
          !RELEASABLE_RESERVATION_DETAILS.has(evidence.reservationDetail)) {
        return { save: false, value: false };
      }
      task.noWriteEvidence = evidence;
      return { save: true, value: true };
    }, { hydration: { chunks: 'none' } });
    return saved?.value === true;
  } catch {
    return false;
  }
}

export function getPendingNoWriteApprovalRelease(
  task: ReviewTask,
  reservationDetail = task.executionDetail
): NoWriteEvidence | undefined {
  const evidence = task.noWriteEvidence;
  if (evidence && evidence.reservationDetail === reservationDetail && matchesReservation(task, evidence)) {
    return evidence;
  }
}

/**
 * Stamps a new generation on the campaign fields an update is about to change (REST update, at
 * marker registration) or has just recorded (MCP update, at its completion save). The operator
 * reconciliation reads these before its provider read and again inside its save: a different
 * value means another update ran in between, even when it has already finished and removed its
 * marker and even when it put the old value back.
 */
export function stampAdCampaignFieldGenerations(
  campaign: Pick<AdCampaign, 'statusOpGeneration' | 'budgetOpGeneration'>,
  fields: { status?: boolean; budget?: boolean }
): void {
  if (fields.status) campaign.statusOpGeneration = randomToken('adgen', 8);
  if (fields.budget) campaign.budgetOpGeneration = randomToken('adgen', 8);
}

// Re-register on an uncertain outcome even if an operator cleared the original marker
// during the provider request. A concurrent read must observe a new generation.
export function trackAdOperation(
  campaign: AdCampaign,
  token: string,
  fields: { status: boolean; budget: boolean },
  pending: boolean
): void {
  const update = (tokens: string[] = []) => {
    const others = tokens.filter((item) => item !== token);
    return pending ? [...others, token] : others;
  };
  if (fields.status) {
    campaign.activeStatusOps = update(campaign.activeStatusOps);
    if (!campaign.activeStatusOps.length) campaign.statusOverlapDetected = false;
    else if (campaign.activeStatusOps.length > 1) campaign.statusOverlapDetected = true;
  }
  if (fields.budget) {
    campaign.activeBudgetOps = update(campaign.activeBudgetOps);
    if (!campaign.activeBudgetOps.length) campaign.budgetOverlapDetected = false;
    else if (campaign.activeBudgetOps.length > 1) campaign.budgetOverlapDetected = true;
  }
  stampAdCampaignFieldGenerations(campaign, fields);
}

/**
 * A durable no-write record proves the provider attempt finished even when cleanup failed.
 * Retire its campaign marker without changing the owning task's reservation.
 */
export function retireFinishedAdOperationMarkers(
  reviewTasks: ReviewTask[],
  campaign: Pick<
    AdCampaign,
    'id' | 'blogId' | 'activeStatusOps' | 'activeBudgetOps' | 'statusOverlapDetected' | 'budgetOverlapDetected'
  >
): string[] {
  const retired: string[] = [];
  for (const task of reviewTasks) {
    const marker = task.pendingOpToken;
    if (
      !marker ||
      task.actionKind !== 'ad_campaign_update' ||
      task.blogId !== campaign.blogId ||
      task.actionPayload?.campaignId !== campaign.id ||
      !task.consumedAt
    ) {
      continue;
    }
    const evidence = getPendingNoWriteApprovalRelease(task, 'Reserved for REST ad campaign update.');
    if (!evidence) continue;
    let removed = false;
    if (Array.isArray(campaign.activeStatusOps) && campaign.activeStatusOps.includes(marker)) {
      campaign.activeStatusOps = campaign.activeStatusOps.filter((tok) => tok !== marker);
      if (campaign.activeStatusOps.length === 0) campaign.statusOverlapDetected = false;
      removed = true;
    }
    if (Array.isArray(campaign.activeBudgetOps) && campaign.activeBudgetOps.includes(marker)) {
      campaign.activeBudgetOps = campaign.activeBudgetOps.filter((tok) => tok !== marker);
      if (campaign.activeBudgetOps.length === 0) campaign.budgetOverlapDetected = false;
      removed = true;
    }
    if (removed) retired.push(marker);
  }
  return retired;
}

export function noWriteRecoveryMessage(evidenceSaved: boolean): string {
  return evidenceSaved
    ? 'The provider write did not occur. Retry the same action or release its reservation from the review task.'
    : 'The provider write did not occur, but storage could not record the outcome. The reservation remains held. Request a fresh approval.';
}
