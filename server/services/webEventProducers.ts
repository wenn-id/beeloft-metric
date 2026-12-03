import type { WebEventRow } from '../types.js';

/**
 * Who produced a stored web event. Brand analytics aggregate production traffic only:
 * the brand's own website (`site`) and its public SmartLinks (`smartlink`).
 *
 * The producer is recorded at ingestion in the event type. Dashboard telemetry (`/s`, `/s/session`)
 * is stored as `dashboard`, the Connections test beacon as `verification`, product telemetry (`/p`)
 * as `telemetry`. The public collector can only write `pageview`, `session`, `event` or `telemetry`,
 * so an external site's event is never mistaken for dashboard traffic because of its name.
 */
export type WebEventProducer = 'site' | 'smartlink' | 'dashboard' | 'verification' | 'telemetry';

const LEGACY_DASHBOARD_NAMES = ['route_view', 'session_init', 'login_success', 'register_success'];
const LEGACY_PING_NAME = 'verification_ping';
const LEGACY_PING_PATH = '/verification-test';
const HEX16_RE = /^[0-9a-f]{16}$/;

/**
 * Session ids the dashboard itself issued before producers were recorded: `/s/session` minted
 * `ses_` + 16 hex characters, and the SPA fell back to `ses-anon`. The embeddable tracker issues
 * `ses_` + at most 10 base-36 characters (or `ses_anon`), so the two never collide.
 */
function isLegacyDashboardSessionId(sessionId: string): boolean {
  if (sessionId === 'ses-anon') return true;
  return sessionId.length === 20 && sessionId.startsWith('ses_') && HEX16_RE.test(sessionId.slice(4));
}

export function webEventProducer(ev: Pick<WebEventRow, 'eventType' | 'eventName' | 'path' | 'sessionId'>): WebEventProducer {
  if (ev.eventType === 'telemetry') return 'telemetry';
  if (ev.eventType === 'dashboard') return 'dashboard';
  if (ev.eventType === 'verification') return 'verification';
  if (ev.eventType === 'smartlink_click') return 'smartlink';
  const name = ev.eventName.toLowerCase();
  // Rows stored before the producer was recorded, recognised by their identifiable signature.
  if (name === LEGACY_PING_NAME && ev.path === LEGACY_PING_PATH) return 'verification';
  if (LEGACY_DASHBOARD_NAMES.includes(name) && isLegacyDashboardSessionId(ev.sessionId)) return 'dashboard';
  if (name === 'smartlink_view') return 'smartlink';
  return 'site';
}

/** Production website and SmartLink traffic: the only events brand analytics may aggregate. */
export function isBrandTrafficEvent(ev: Pick<WebEventRow, 'eventType' | 'eventName' | 'path' | 'sessionId'>): boolean {
  const producer = webEventProducer(ev);
  return producer === 'site' || producer === 'smartlink';
}

/**
 * The same selector as `isBrandTrafficEvent`, for SQL over `web_events`. Keep the two in step:
 * every aggregate in both repositories must use one of them and nothing else.
 */
export const BRAND_TRAFFIC_SQL = `event_type IN ('pageview', 'session', 'event', 'smartlink_click')
  AND NOT (lower(event_name) = '${LEGACY_PING_NAME}' AND path = '${LEGACY_PING_PATH}')
  AND NOT (
    lower(event_name) IN (${LEGACY_DASHBOARD_NAMES.map((n) => `'${n}'`).join(', ')})
    AND (
      session_id = 'ses-anon'
      OR (
        length(session_id) = 20
        AND substr(session_id, 1, 4) = 'ses_'
        AND substr(session_id, 5) NOT GLOB '*[^0-9a-f]*'
      )
    )
  )`;
