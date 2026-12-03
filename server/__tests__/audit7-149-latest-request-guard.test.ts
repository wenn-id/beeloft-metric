import { describe, expect, it } from 'vitest';
import { createLatestRequestGuard } from '../../src/utils/latestRequest.js';

/** A request whose response the test releases by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * The loader shape both views use: capture the scope on screen, await the response, apply it only
 * when the ticket still accepts it, and clear what is shown when the scope changes.
 */
function panel<T>() {
  const guard = createLatestRequestGuard();
  const state: { shown: T | null; loading: boolean; error: string } = { shown: null, loading: false, error: '' };
  async function load(scope: string, request: Promise<T>): Promise<void> {
    const ticket = guard.begin(scope);
    if (ticket.scopeChanged) state.shown = null;
    state.loading = true;
    try {
      const value = await request;
      if (!ticket.accept()) return;
      state.shown = value;
      state.loading = false;
    } catch (err) {
      if (!ticket.isCurrent()) return;
      state.error = String(err);
      state.loading = false;
    }
  }
  return { guard, state, load };
}

describe('Analytics audit #36 (#149): a slow response is never shown under another brand', () => {
  it('real-time: brand A (80 visitors) answers after brand B (2 visitors); B keeps showing 2', async () => {
    const view = panel<{ activeVisitors: number }>();
    const a = deferred<{ activeVisitors: number }>();
    const b = deferred<{ activeVisitors: number }>();

    const loadA = view.load('brandA|real-time', a.promise);
    const loadB = view.load('brandB|real-time', b.promise);
    // While B loads nothing of A is on screen.
    expect(view.state.shown).toBeNull();

    b.resolve({ activeVisitors: 2 });
    await loadB;
    expect(view.state.shown).toEqual({ activeVisitors: 2 });

    a.resolve({ activeVisitors: 80 });
    await loadA;
    // Without the guard this is 80 under brand B until the next successful poll.
    expect(view.state.shown).toEqual({ activeVisitors: 2 });
  });

  it('advertising: brand A (spend 1,000) answers after brand B (spend 10); B keeps showing 10', async () => {
    const view = panel<{ spend: number }>();
    const a = deferred<{ spend: number }>();
    const b = deferred<{ spend: number }>();

    const loadA = view.load('brandA', a.promise);
    const loadB = view.load('brandB', b.promise);
    b.resolve({ spend: 10 });
    await loadB;
    a.resolve({ spend: 1000 });
    await loadA;

    expect(view.state.shown).toEqual({ spend: 10 });
    expect(view.state.loading).toBe(false);
  });

  it('a late failure of the previous brand does not put an error on the current one', async () => {
    const view = panel<{ spend: number }>();
    const a = deferred<{ spend: number }>();
    const b = deferred<{ spend: number }>();

    const loadA = view.load('brandA', a.promise);
    const loadB = view.load('brandB', b.promise);
    b.resolve({ spend: 10 });
    await loadB;
    a.reject(new Error('timeout'));
    await loadA;

    expect(view.state.error).toBe('');
    expect(view.state.shown).toEqual({ spend: 10 });
  });

  it('old data is cleared when the scope changes, not when the same scope reloads', async () => {
    const view = panel<{ activeVisitors: number }>();
    await view.load('brandA|real-time', Promise.resolve({ activeVisitors: 80 }));
    expect(view.state.shown).toEqual({ activeVisitors: 80 });

    // The 5-second poll of the same brand keeps the last figure on screen while it loads.
    const poll = deferred<{ activeVisitors: number }>();
    const polling = view.load('brandA|real-time', poll.promise);
    expect(view.state.shown).toEqual({ activeVisitors: 80 });
    poll.resolve({ activeVisitors: 81 });
    await polling;
    expect(view.state.shown).toEqual({ activeVisitors: 81 });

    // Another brand: A's figure is gone before B's answer exists.
    const b = deferred<{ activeVisitors: number }>();
    const loadB = view.load('brandB|real-time', b.promise);
    expect(view.state.shown).toBeNull();
    b.resolve({ activeVisitors: 2 });
    await loadB;
  });

  it('within one brand an older poll never replaces a newer one', async () => {
    const view = panel<{ activeVisitors: number }>();
    const first = deferred<{ activeVisitors: number }>();
    const second = deferred<{ activeVisitors: number }>();

    const loadFirst = view.load('brandA|real-time', first.promise);
    const loadSecond = view.load('brandA|real-time', second.promise);
    second.resolve({ activeVisitors: 7 });
    await loadSecond;
    first.resolve({ activeVisitors: 5 });
    await loadFirst;

    expect(view.state.shown).toEqual({ activeVisitors: 7 });
  });

  it('slow polls still show: a response is not stale merely because the next poll has started', async () => {
    const view = panel<{ activeVisitors: number }>();
    const first = deferred<{ activeVisitors: number }>();
    const second = deferred<{ activeVisitors: number }>();

    const loadFirst = view.load('brandA|real-time', first.promise);
    const loadSecond = view.load('brandA|real-time', second.promise);
    first.resolve({ activeVisitors: 5 });
    await loadFirst;
    // A "latest request only" counter would drop this and, on a slow link, never show anything.
    expect(view.state.shown).toEqual({ activeVisitors: 5 });

    second.resolve({ activeVisitors: 6 });
    await loadSecond;
    expect(view.state.shown).toEqual({ activeVisitors: 6 });
  });

  it('switching A, B and back to A drops the request A started before the switch', async () => {
    const view = panel<{ spend: number }>();
    const stale = deferred<{ spend: number }>();
    const fresh = deferred<{ spend: number }>();

    const loadStale = view.load('brandA', stale.promise);
    await view.load('brandB', Promise.resolve({ spend: 10 }));
    const loadFresh = view.load('brandA', fresh.promise);
    stale.resolve({ spend: 999 });
    await loadStale;
    expect(view.state.shown).toBeNull();

    fresh.resolve({ spend: 1000 });
    await loadFresh;
    expect(view.state.shown).toEqual({ spend: 1000 });
  });

  it('invalidate() drops everything in flight (section left, view unmounted)', async () => {
    const guard = createLatestRequestGuard();
    const ticket = guard.begin('brandA|real-time');
    expect(ticket.isCurrent()).toBe(true);
    guard.invalidate();
    expect(ticket.isCurrent()).toBe(false);
    expect(ticket.accept()).toBe(false);
    // The next request of the same scope starts clean.
    const next = guard.begin('brandA|real-time');
    expect(next.scopeChanged).toBe(true);
    expect(next.accept()).toBe(true);
  });
});
