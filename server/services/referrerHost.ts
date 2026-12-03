/**
 * One rule for the host a stored referrer is grouped under in the real-time "top referrers" list.
 *
 * Referrers are normalised by the URL parser once, at ingest (`sanitizeTelemetryReferrer` stores
 * `origin + pathname`), so a stored value is `scheme://host[:port]/path`. Both repositories read the
 * host back with the same string rule, written once in TypeScript and once as the equivalent SQL
 * expression, so the memory and D1 paths always put an event in the same bucket:
 *
 *   1. trim, drop everything up to and including the first `://`
 *   2. cut at the first `/`
 *   3. a bracketed IPv6 literal (`[2001:db8::1]`, optionally followed by `:port`) is kept whole,
 *      brackets included; any other host is cut at its first `:` (the port)
 *   4. lowercase
 */
export function referrerHostLabel(referrer: string): string {
  const clean = referrer.trim();
  const schemeAt = clean.indexOf('://');
  const noScheme = schemeAt >= 0 ? clean.slice(schemeAt + 3) : clean;
  const slashAt = noScheme.indexOf('/');
  const hostAndPort = slashAt >= 0 ? noScheme.slice(0, slashAt) : noScheme;
  let host: string;
  const closeAt = hostAndPort.indexOf(']');
  if (hostAndPort.startsWith('[') && closeAt > 0) {
    host = hostAndPort.slice(0, closeAt + 1);
  } else {
    const colonAt = hostAndPort.indexOf(':');
    host = colonAt >= 0 ? hostAndPort.slice(0, colonAt) : hostAndPort;
  }
  return host.toLowerCase();
}

/**
 * SQL twin of `referrerHostLabel`, steps 3 and 4, applied to a column that already holds the
 * `host[:port]` part (steps 1 and 2 are done by the surrounding query).
 */
export function referrerHostSql(hostAndPort: string): string {
  return `lower(
    CASE
      WHEN substr(${hostAndPort}, 1, 1) = '[' AND instr(${hostAndPort}, ']') > 1
        THEN substr(${hostAndPort}, 1, instr(${hostAndPort}, ']'))
      WHEN instr(${hostAndPort}, ':') > 0 THEN substr(${hostAndPort}, 1, instr(${hostAndPort}, ':') - 1)
      ELSE ${hostAndPort}
    END
  )`;
}
