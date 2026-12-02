import type { PlatformGlobalMeta, UserAccountRow } from '../types.js';

export function resolveEffectiveFeatures(
  globalFlags: Record<string, boolean> | undefined,
  userFeatures: Record<string, boolean> | undefined,
  role: UserAccountRow['role']
): Record<string, boolean> {
  return {
    ...(userFeatures ?? {}),
    ...(globalFlags ?? {}),
    ENABLE_BACKOFFICE: role === 'ADMIN'
  };
}

export function isFeatureEnabledForAccount(
  user: UserAccountRow | null | undefined,
  meta: PlatformGlobalMeta | null | undefined,
  flagKey: string
): boolean {
  if (!user) {
    return meta?.featureFlags?.[flagKey] !== false;
  }
  const effective = resolveEffectiveFeatures(
    meta?.featureFlags,
    user.workspace.user.features,
    user.role
  );
  return effective[flagKey] !== false;
}
