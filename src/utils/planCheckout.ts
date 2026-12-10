import type { UserStatus } from '../types/api';

export function planCheckoutAction(
  planId: UserStatus['plan'],
  user: Pick<UserStatus, 'plan' | 'trialActive' | 'validUntil' | 'role' | 'brandLimit'> | null
): 'switch-to-free' | 'checkout' | 'current' | 'subscribe' | 'renew' {
  if (planId !== user?.plan) return planId === 'FREE' ? 'switch-to-free' : 'checkout';
  if (planId === 'FREE' || user.role === 'ADMIN' || user.brandLimit >= 999999) return 'current';
  if (user.trialActive) return 'subscribe';
  return Number.isFinite(Date.parse(user.validUntil)) ? 'renew' : 'checkout';
}
