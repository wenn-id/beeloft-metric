import type { UserStatus } from '../types/api';

const ADMIN_SENTINEL_EXPIRY_MS = Date.UTC(2099, 0, 1);

export function planCheckoutAction(
  planId: UserStatus['plan'],
  user: Pick<UserStatus, 'plan' | 'trialActive' | 'validUntil' | 'role' | 'brandLimit'> | null
): 'switch-to-free' | 'checkout' | 'current' | 'subscribe' | 'renew' {
  if (planId !== user?.plan) return planId === 'FREE' ? 'switch-to-free' : 'checkout';
  if (planId === 'FREE' || user.role === 'ADMIN' || user.brandLimit >= 999999) return 'current';
  if (user.trialActive) return 'subscribe';
  const validUntilMs = Date.parse(user.validUntil);
  if (!Number.isFinite(validUntilMs)) return 'checkout';
  return validUntilMs >= ADMIN_SENTINEL_EXPIRY_MS ? 'current' : 'renew';
}
