import type { WebEventRow } from '../types.js';

/**
 * Who produced a stored web event. Brand analytics aggregate production traffic only:
 * the brand's own website (`site`) and its public SmartLinks (`smartlink`).
 *
 * The producer is recorded at ingestion in the event type. Dashboard telemetry (`/s`, `/s/session`)
 * is stored as `dashboard`, the Connections test beacon as `verification`, product telemetry (`/p`)
 * as `telemetry`. The public collector can only write `pageview`, `session`, `event` or `telemetry`,
 * so an external site's event is never mistaken for dashboard traffic because of its name. A beacon
 * from a positively identified automated client is stored as `machine`: kept, never counted as a
 * visitor, and never deleted by a heuristic. `click` is a site event whose measured action is a
 * click (see `isWebClickEvent`).
 */
export type WebEventProducer = 'site' | 'smartlink' | 'dashboard' | 'verification' | 'telemetry' | 'machine';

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
  if (ev.eventType === 'machine') return 'machine';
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
export const BRAND_TRAFFIC_SQL = `event_type IN ('pageview', 'session', 'event', 'click', 'smartlink_click')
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

/**
 * A pageview is a page load reported by the tracker or a public SmartLink page view. This is the one
 * definition behind the daily impressions, the materialised facts and the real-time pageview card,
 * so the same visit can never count once on one surface and twice on another. A SmartLink click, a
 * custom event and a `session` beacon are not page loads.
 */
export function isWebPageviewEvent(ev: Pick<WebEventRow, 'eventType'>): boolean {
  return ev.eventType === 'pageview';
}

/** SQL twin of `isWebPageviewEvent`. */
export const WEB_PAGEVIEW_SQL = `event_type = 'pageview'`;

const LEGACY_OUTBOUND_NAME = 'outbound_click';

/**
 * A click is an event whose measured action is a click, never an event whose name merely contains
 * the word. Three exact cases:
 *   - `smartlink_click`: a click on a public SmartLink button;
 *   - `click`: the typed action the embed records for an outbound link, and the explicit mapping a
 *     site uses for its own click conversions (`BeeloftTracker.track(name, { click: true })`);
 *   - an `event` named exactly `outbound_click` (optionally followed by `:` and its destination):
 *     the action name the embed sent for outbound links before the typed action existed. This is
 *     how stored history is read, so no stored row has to be rewritten.
 * A custom event such as `nonclick_impression` or `button_click` is an interaction, not a click.
 */
export function isWebClickEvent(ev: Pick<WebEventRow, 'eventType' | 'eventName'>): boolean {
  if (ev.eventType === 'smartlink_click' || ev.eventType === 'click') return true;
  if (ev.eventType !== 'event') return false;
  const name = ev.eventName.toLowerCase();
  return name === LEGACY_OUTBOUND_NAME || name.startsWith(`${LEGACY_OUTBOUND_NAME}:`);
}

/** SQL twin of `isWebClickEvent`. */
export const WEB_CLICK_SQL = `(event_type IN ('smartlink_click', 'click')
  OR (event_type = 'event' AND (
    lower(event_name) = '${LEGACY_OUTBOUND_NAME}'
    OR substr(lower(event_name), 1, ${LEGACY_OUTBOUND_NAME.length + 1}) = '${LEGACY_OUTBOUND_NAME}:'
  )))`;

/** An interaction is a click or any custom event the site reported. */
export function isWebInteractionEvent(ev: Pick<WebEventRow, 'eventType' | 'eventName'>): boolean {
  return ev.eventType === 'event' || isWebClickEvent(ev);
}

/** SQL twin of `isWebInteractionEvent`. */
export const WEB_INTERACTION_SQL = `(event_type = 'event' OR ${WEB_CLICK_SQL})`;

/**
 * Whether an event's `path` is the page the visitor was on. The embed used to send an outbound
 * link's destination as the path of its click event (stored as exactly `outbound_click` with an
 * absolute URL), and an event whose source page is unknown is stored with an empty path. Neither
 * names a page of the site, so neither may appear as an active page.
 */
export function hasSourcePagePath(ev: Pick<WebEventRow, 'eventName' | 'path'>): boolean {
  if (!ev.path) return false;
  return !(ev.eventName.toLowerCase() === LEGACY_OUTBOUND_NAME && /^https?:\/\//i.test(ev.path));
}

/** SQL twin of `hasSourcePagePath`. */
export const SOURCE_PAGE_PATH_SQL = `path != ''
  AND NOT (lower(event_name) = '${LEGACY_OUTBOUND_NAME}' AND (lower(path) LIKE 'http://%' OR lower(path) LIKE 'https://%'))`;

/** Country code stored for a visitor whose country the edge did not report. */
export const UNKNOWN_COUNTRY_CODE = 'UN';

/**
 * User-Agent markers of clients that identify themselves as automated: crawlers, link-preview
 * fetchers, uptime monitors and headless browsers. Deliberately a short list of self-declared
 * agents; anything not positively identified stays ordinary traffic.
 */
const AUTOMATED_AGENT_RE =
  /bot\b|bot\/|crawler|spider|slurp|headlesschrome|phantomjs|lighthouse|pagespeed|pingdom|uptimerobot|statuscake|gtmetrix|facebookexternalhit|whatsapp\/|telegrambot|embedly|python-requests|curl\/|wget\/|go-http-client/i;

/**
 * Whether a collector request comes from a positively identified automated client: the browser
 * itself reports automation control (`navigator.webdriver`), or the User-Agent names an automated
 * agent. A missing User-Agent is not evidence of automation.
 */
export function isAutomatedClient(input: { userAgent?: unknown; declaredAutomated?: unknown }): boolean {
  if (input.declaredAutomated === true) return true;
  return typeof input.userAgent === 'string' && AUTOMATED_AGENT_RE.test(input.userAgent);
}

const CLIENT_EVENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Stored row id of a tracker event that carries a client event id. The id is scoped to the brand,
 * so the primary key of `web_events` is the (brand, eventId) uniqueness the collector needs: the
 * same logical event delivered twice maps to the same row. Returns null for a missing or malformed
 * id, in which case the collector mints a random one as before.
 */
export function webEventRowId(blogId: number, clientEventId: unknown): string | null {
  if (typeof clientEventId !== 'string' || !CLIENT_EVENT_ID_RE.test(clientEventId)) return null;
  return `wev_${blogId}_${clientEventId}`;
}
