// web/lib/calendarSync.ts
// AA-1011 part 3: the shapes of GET /calendar/connections (a member's own Google / Microsoft 365 calendar, into which
// the CRM pushes departures and tasks one way) and the pure helpers of the Calendar card (components/calendar/
// CalendarSyncPanel.tsx), shown on the Content studio's Account > Integrations and, since S310, on the CRM's own
// Settings > Your calendar (a CRM-only member has no studio role, so could not reach the studio card).
// The OAuth consent comes back through /connect/mail/callback (the mailbox's redirect URI); a calendar state starts
// with "cal." so the callback sends the browser to the card, "cal.crm." to the CRM's page (the API picks the prefix from
// the start's return_to; the prefix only routes, the sealed part decides). No route returns a token. Edge-safe.

export type CalendarProvider = "google" | "microsoft";
export type CalendarScope = "mine" | "agency";
/** Which card started the consent, so the callback sends it back there (the start's ``return_to``). */
export type CalendarReturnTo = "studio" | "crm";

export interface CalendarConnection {
  calendar_connection_id: string;
  member_id: string;
  provider: CalendarProvider;
  scope: CalendarScope;
  status: "active" | "revoked";
  address: string;
  failure_class: string | null;
  last_sync_at: string | null;
  last_ok_at: string | null;
  event_count: number;
  revoked_at: string | null;
  created_at: string | null;
}

export interface CalendarConnectionsView {
  connections: CalendarConnection[];
  providers: Record<CalendarProvider, boolean>;
  kinds: string[];
  /** Set by the studio's handler (lib/studio/calendar.ts): false when the person has no CRM role in the studio's
   *  agency (or the agency has no CRM), so the card offers no connection. */
  available?: boolean;
}

export const CALENDAR_PROVIDERS: readonly CalendarProvider[] = ["google", "microsoft"];
export const CALENDAR_STATE_PREFIX = "cal.";
/** A consent the CRM's Settings > Your calendar started (S310; app.calendar.oauth_sync.CRM_STATE_PREFIX). */
export const CRM_CALENDAR_STATE_PREFIX = "cal.crm.";
/** Where the OAuth callback sends a calendar consent back to (the Content studio card). */
export const CALENDAR_RETURN = "/portal/account/integrations";
/** The CRM's own calendar page (every CRM role; the member's own calendar only). */
export const CRM_CALENDAR_RETURN = "/settings/calendar";

export function isCalendarState(state: string | null | undefined): boolean {
  return typeof state === "string" && state.startsWith(CALENDAR_STATE_PREFIX);
}

/** The page a calendar consent goes back to: the CRM's page for a "cal.crm." state, else the studio card. */
export function calendarReturnPath(state: string | null | undefined): string {
  return typeof state === "string" && state.startsWith(CRM_CALENDAR_STATE_PREFIX) ? CRM_CALENDAR_RETURN : CALENDAR_RETURN;
}

/** The completion the callback handed over in the page's query (``calendar_code`` + ``calendar_state``), or the
 *  provider's error code, or nothing. */
export function calendarReturn(search: URLSearchParams):
  | { code: string; state: string }
  | { error: string }
  | null {
  const error = search.get("calendar_error");
  if (error) return { error: ["denied", "provider", "invalid"].includes(error) ? error : "provider" };
  const code = search.get("calendar_code");
  const state = search.get("calendar_state");
  if (!code || !isCalendarState(state)) return null;
  return { code, state: state as string };
}

export type ConnectionHealth = "syncing" | "needs_reconnect" | "aa_setup" | "disconnecting" | "waiting";

/** What the card says about one connection: disconnecting (the clean-up runs), needs a reconnect (the provider
 *  refused the token or a permission), Adventure Asia's setup (S310: the push recorded vendor_rejected, e.g. the
 *  Calendar API off in AA's project or AA's own OAuth client refused; a reconnect would not help), syncing (a push
 *  succeeded) or waiting for its first push. */
export function connectionHealth(c: CalendarConnection): ConnectionHealth {
  if (c.status === "revoked") return "disconnecting";
  if (c.failure_class === "auth_revoked" || c.failure_class === "permission_missing") return "needs_reconnect";
  if (c.failure_class === "vendor_rejected") return "aa_setup";
  return c.last_ok_at ? "syncing" : "waiting";
}

export const HEALTH_TONE: Record<ConnectionHealth, "success" | "danger" | "warning" | "neutral"> = {
  syncing: "success",
  needs_reconnect: "danger",
  aa_setup: "warning",
  disconnecting: "warning",
  waiting: "neutral",
};

/** The connection of one provider, if any. */
export function connectionOf(view: CalendarConnectionsView | null, provider: CalendarProvider): CalendarConnection | null {
  return view?.connections.find((c) => c.provider === provider) ?? null;
}

/** The CRM API path of a disconnect (the "plan ended" page sends it through the BFF: a BFF_ROUTES line of lib/bff.ts). */
export function disconnectPath(c: Pick<CalendarConnection, "calendar_connection_id">): string {
  return `calendar/connections/${c.calendar_connection_id}/disconnect`;
}

/** Error codes the card words itself; anything else gets the generic line. */
export const KNOWN_ERRORS = [
  "mail_oauth_not_configured",
  "oauth_state_expired",
  "oauth_state_invalid",
  "calendar_disconnect_pending",
  // S310: the consent left the calendar permission unticked; nothing was stored.
  "calendar_scope_not_granted",
  "denied",
  // AA-1189 D6: the agency's CRM plan ended past its grace period: no new connection (the list and the disconnect
  // stay open).
  "crm_not_entitled",
] as const;
export type KnownError = (typeof KNOWN_ERRORS)[number] | "generic";

export function errorKey(detail: string | null | undefined): KnownError {
  return (KNOWN_ERRORS as readonly string[]).includes(detail ?? "") ? (detail as KnownError) : "generic";
}

/** The JSON answer of one card call: the data, or the API's refusal code (``redirecting`` while the page reloads to
 *  sign in again, then no message is shown). */
export type CalendarSent<T> = { ok: true; data: T } | { ok: false; detail: string; redirecting?: true };

/** How a card reaches the CRM API: the studio's route handler (lib/studio/calendar.ts) or the CRM's browser BFF. The
 *  path is the part after calendar/connections ("oauth/start", "oauth/complete", "<id>/disconnect"). */
export type CalendarSend = <T>(path: string, body?: unknown) => Promise<CalendarSent<T>>;

/** The CRM API path of a card write (the CRM card sends it through the BFF allow-list). */
export function connectionsPath(rest: string): string {
  return `calendar/connections/${rest}`;
}
