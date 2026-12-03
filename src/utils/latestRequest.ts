/**
 * Keeps an asynchronous loader from showing a response that no longer belongs on screen.
 *
 * A view declares what it is showing as a scope key (for example brand + section) each time it
 * starts a request. A response may be applied only when
 *   - its scope is still the one on screen (a slow response for brand A must not land under B), and
 *   - no newer request of that scope has been applied already (an old poll must not replace a
 *     newer one).
 * A response of the current scope is never discarded merely because a later request has started:
 * a 5-second poll over a slow connection would otherwise never show anything.
 */
export interface RequestTicket {
  /** True when this request started in a different scope than the previous one: old data should be cleared. */
  readonly scopeChanged: boolean;
  /** Whether the response may still be applied. Does not consume the ticket. */
  isCurrent(): boolean;
  /** Returns true once, when the response may be applied; marks older requests of the scope stale. */
  accept(): boolean;
}

export interface LatestRequestGuard {
  begin(scopeKey: string): RequestTicket;
  /** Marks every request in flight stale (the view is going away or its data was reset). */
  invalidate(): void;
}

export function createLatestRequestGuard(): LatestRequestGuard {
  let scope: string | null = null;
  let issued = 0;
  let applied = 0;

  return {
    begin(scopeKey: string): RequestTicket {
      const scopeChanged = scopeKey !== scope;
      if (scopeChanged) {
        scope = scopeKey;
        // Everything issued before the switch is stale, also after switching back (A, B, A).
        applied = issued;
      }
      const seq = (issued += 1);
      const isCurrent = () => scopeKey === scope && seq > applied;
      return {
        scopeChanged,
        isCurrent,
        accept(): boolean {
          if (!isCurrent()) return false;
          applied = seq;
          return true;
        }
      };
    },
    invalidate(): void {
      scope = null;
      applied = issued;
    }
  };
}
