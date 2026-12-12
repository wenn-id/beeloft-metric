import {
  WorkspaceConflictError,
  type PlatformRepository,
  type SaveUserOptions,
  type UserAccountRow,
  type UserHydrationOptions
} from '../types.js';

export interface AtomicMutationResult<T = unknown> {
  save: boolean;
  value: T;
}

export async function runAtomicUserMutation<R extends AtomicMutationResult<unknown>>(
  repo: PlatformRepository,
  userId: number,
  mutator: (user: UserAccountRow) => Promise<R> | R,
  options?: {
    initialUser?: UserAccountRow;
    maxAttempts?: number;
    hydration?: UserHydrationOptions;
    saveOptions?: SaveUserOptions;
  }
): Promise<{ user: UserAccountRow; value: R['value'] } | null> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 5);

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const fresh =
      attempt === 0 && options?.initialUser
        ? options.initialUser
        : await repo.getUserById(userId, options?.hydration);
    if (!fresh) return null;

    const outcome = await mutator(fresh);
    if (!outcome.save) {
      return { user: fresh, value: outcome.value };
    }

    try {
      await repo.saveUser(fresh, options?.saveOptions);
      return { user: fresh, value: outcome.value };
    } catch (err) {
      if (err instanceof WorkspaceConflictError && attempt < maxAttempts - 1) {
        continue;
      }
      throw err;
    }
  }

  throw new WorkspaceConflictError(userId);
}
