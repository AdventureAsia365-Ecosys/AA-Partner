// web/lib/aa.ts
// AA-947 (card CRM-19) — the shapes of the Adventure Asia supply API (api/app/routers/aa.py, the `aa` block of a
// booking line from api/app/booking/views.py) and the small pure helpers the Bookings tab uses. An AA line is
// read-only: the agent only asks for things (quote, hold, confirm, release, re-quote); while Booking has not answered
// the line reads "AA pending" (with the next try when Booking is down).

export type AaAction = "hold" | "confirm" | "release" | "requote";
export const AA_ACTIONS: readonly AaAction[] = ["hold", "confirm", "release", "requote"];
export const AA_SUB_STATUSES = [
  "pending",
  "quoted",
  "sold_out",
  "held",
  "on_request",
  "declined",
  "expired",
  "released",
  "not_served",
  "failed",
] as const;
export type AaSubStatus = (typeof AA_SUB_STATUSES)[number];
export const COMPONENT_KINDS = ["trip_plan", "hotel_room", "transfer", "guide", "activity", "entrance", "meal"] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

/** AA-1357 (contract booking.b2b.v1 1.15): what AA's suppliers answered before the agency quotes the line. */
export const AA_SUPPLIER_STATES = ["waiting", "confirmed", "price_changed", "declined", "not_requested"] as const;
export type AaSupplierState = (typeof AA_SUPPLIER_STATES)[number];

export interface AaSupplier {
  state: AaSupplierState;
  /** When the supplier must answer (waiting only). */
  due_at: string | null;
}

export interface AaPending {
  aa_request_id: string;
  kind: "quote" | "requote" | "hold" | "confirm" | "release" | "refresh";
  attempts: number;
  next_attempt_at: string;
  last_error_class: string | null;
}

export interface AaBlock {
  sub_status: AaSubStatus | null;
  tour_source_id: string | null;
  component_kind: ComponentKind | null;
  currency: string | null;
  pax: { adult?: number; child?: number; infant?: number; nights?: number } | null;
  /** AA-1456 (booking.b2b.v1 1.24): the price option the agency picked (an opaque ref); null or absent = AA's default. */
  price_option_ref?: string | null;
  /** AA-1466 (1.26): AA no longer offers that price; the line keeps its price and waits for a new pick. */
  price_option_withdrawn?: boolean;
  quote_valid_until: string | null;
  hold_expires_at: string | null;
  hold_id: string | null;
  booking_id: string | null;
  from_price: { amount: string; currency: string } | null;
  below_from_price: boolean | null;
  decline_code: string | null;
  result_code: string | null;
  no_longer_offered: boolean;
  pending: AaPending | null;
  actions: AaAction[];
  /** AA-1357: null (or absent from an older API) when no supplier was asked. */
  supplier?: AaSupplier | null;
  /** AA-1359: AA's final price from its suppliers' confirmed nets; null (or absent) when never priced again. The b2b_*
   * amounts are stripped for a role without view_margin. */
  final?: AaFinal | null;
}

/** AA-1359 (contract booking.b2b.v1 1.18): every AA price is provisional until AA confirms. AA's final price from its
 * suppliers' confirmed nets applies at once, up or down (business owner decision D4b = C); the line shows it. */
export interface AaFinal {
  status: "applied";
  direction?: "lower" | "higher" | "unchanged" | null;
  b2b_price?: string | null;
  b2b_provisional_price?: string | null;
  /** Signed: final - provisional ("50.00", "-30.00"). */
  b2b_change?: string | null;
  currency: string | null;
  /** AA-1355 (contract 1.20): until when AA keeps the hold at this price (the hold's end; release before it is free).
   * Null or absent when unknown (a final quote made before 1.20). */
  hold_kept_until?: string | null;
}

export interface CatalogTour {
  source_id: string;
  title: string;
  country_code: string | null;
  duration_days: number | null;
}

export interface AaComponent {
  component_id: string;
  kind: ComponentKind;
  day_no: number | null;
}

export interface AaDeparture {
  departure_id: string;
  start_date: string;
  available: number;
  status: string;
  auto_confirm: boolean;
}

export interface AaProduct {
  tour_source_id: string;
  has_fixed_departures: boolean;
  components: AaComponent[];
  departures: AaDeparture[];
  from_price: { amount: string; currency: string } | null;
  /** AA-1456 (booking.b2b.v1 1.24): the prices AA offers this agency for a tour several suppliers run, default first;
   * null or absent = no choice on this tour. Opaque refs only: the CRM never names who runs the tour. */
  price_options?: AaPriceOption[] | null;
  /** AA-1471 (booking.b2b.v1 1.25): AA's words for an invented rehearsal price of the tour; null or absent = none. */
  simulated_label?: string | null;
}

export interface AaPriceOption {
  price_option_ref: string;
  default: boolean;
}

/** AA-1456: the short code that tells one price option from another ("opt_9f3a2c1b" -> "9F3A2C"), the same on the add
 * form, on the line and on the AA prices page. Derived from the opaque ref only (pure). */
export function priceOptionCode(ref: string): string {
  const bare = ref.replace(/^opt_/, "").replace(/[^A-Za-z0-9]/g, "");
  return (bare.slice(0, 6) || ref.slice(0, 6)).toUpperCase();
}

/** AA-1456: the agency's own "from" price per person of each price option of one tour, from its AA prices rows (the
 * cheapest twin share per person of the option's rows), in the rows' currency; options without a row are left out. */
export function optionFromPrices(
  items: readonly { source_id: string; price_option_ref?: string | null; b2b_price_per_person?: { amount: string; currency: string } }[],
  sourceId: string,
): Map<string, { amount: string; currency: string }> {
  const out = new Map<string, { amount: string; currency: string }>();
  for (const item of items) {
    const ref = item.price_option_ref;
    const price = item.b2b_price_per_person;
    if (item.source_id !== sourceId || !ref || !price) continue;
    const seen = out.get(ref);
    if (!seen || Number(price.amount) < Number(seen.amount)) out.set(ref, price);
  }
  return out;
}

/** AA-1456: the body part of a picked price option: a trip plan line only, nothing for AA's default (pure). */
export function priceOptionPart(componentKind: string, ref: string | undefined): { price_option_ref?: string } {
  return componentKind === "trip_plan" && ref ? { price_option_ref: ref } : {};
}

/** AA-1456: the price options the form offers for the chosen part: the tour's options on its whole-tour part, else
 * null (no choice). An empty list = AA offers this agency no price for the tour right now. */
export function partPriceOptions(
  product: Pick<AaProduct, "price_options"> | null,
  component: Pick<AaComponent, "kind"> | null,
): AaPriceOption[] | null {
  if (!product || !component || component.kind !== "trip_plan") return null;
  return product.price_options ?? null;
}

/** AA-1456: the ref the form sends: the picked option only when the agency really chose (more than one option and
 * not AA's default), else "" = AA's default. A line sent with "" follows AA's default on every re-quote, so a change
 * of the tour's operator never leaves it on a ref Booking no longer offers. */
export function pickedPriceOption(options: readonly AaPriceOption[] | null, picked: string): string {
  if (!options || options.length < 2 || !picked) return "";
  return picked === defaultPriceOption(options) ? "" : picked;
}

/** The add form can be sent: hydrated, idle, a product and a part chosen, and (AA-1456) the tour priced for the agency. */
export function canAddAaItem(state: {
  hydrated: boolean;
  busy: boolean;
  product: unknown;
  componentId: string;
  options: readonly AaPriceOption[] | null;
}): boolean {
  if (!state.hydrated || state.busy || !state.product || !state.componentId) return false;
  return state.options === null || state.options.length > 0;
}

/** AA-1456: which option the form starts on: the default (Booking lists it first), else the first one; "" when none. */
export function defaultPriceOption(options: readonly AaPriceOption[] | null | undefined): string {
  if (!options || options.length === 0) return "";
  return (options.find((o) => o.default) ?? options[0]).price_option_ref;
}

/** The asks this role may make: a confirm creates a real AA booking, so only the owner and the agent see it (the
 * API's aa_confirm refuses the assistant with 403). The other asks are open to every role. */
export function allowedAaActions(actions: readonly AaAction[], role: string): AaAction[] {
  const confirms = role === "owner" || role === "agent";
  return actions.filter((action) => action !== "confirm" || confirms);
}

/** The sub-status message key; a pending request shows "AA pending" whatever the line's last state was. */
export function statusKey(aa: AaBlock): string {
  if (aa.pending) return "aa.status.pending";
  return `aa.status.${aa.sub_status ?? "confirmed"}`;
}

/** AA-1357: the i18n key of the line's supplier note ("Waiting for supplier", due time added by the caller), or null
 * when there is nothing to say (no supplier asked, every request withdrawn, or a state a later Booking adds). */
export function aaSupplierKey(aa: AaBlock): string | null {
  const state = aa.supplier?.state;
  if (!state || state === "not_requested" || !(AA_SUPPLIER_STATES as readonly string[]).includes(state)) return null;
  if (state === "waiting") return aa.supplier?.due_at ? "aa.supplier.waitingDue" : "aa.supplier.waiting";
  return `aa.supplier.${state}`;
}

/** AA-1359: the i18n key of the line's final price notice, or null when AA never priced the hold again: with the
 * amounts ("AA updated the price after the supplier confirmed: +50.00 USD (first quote 500.00 USD, now 550.00 USD)"), or
 * only the direction for a role that does not see AA's prices (the b2b_* amounts are stripped). */
export function aaFinalKey(aa: AaBlock): string | null {
  const final = aa.final;
  if (!final || final.status !== "applied") return null;
  if (final.b2b_change && final.b2b_price && final.b2b_provisional_price) return "aa.final.changed";
  return `aa.final.${final.direction ?? "unchanged"}`;
}

/** AA-1359: the signed change with its currency ("+50.00 USD", "-30.00 USD", "0.00 USD"); "" when unknown (pure). */
export function signedChange(change: string | null | undefined, currency: string | null | undefined): string {
  if (!change) return "";
  const sign = change.startsWith("-") || /^0+(\.0+)?$/.test(change) ? "" : "+";
  return `${sign}${change} ${currency ?? ""}`.trim();
}

/** AA-1359 (D11): every AA price is provisional until AA confirms it with its suppliers. A quoted or held AA line says so
 * until AA's final price (from the suppliers' confirmed nets) applied. */
export function aaProvisional(aa: AaBlock): boolean {
  return (aa.sub_status === "quoted" || aa.sub_status === "held") && aa.final?.status !== "applied";
}

/** AA-1355: until when AA holds its final price: the kept time, or the hold's own end when an extension ran it
 * later (null when the kept time is unknown: a final quote from before contract 1.20). Pure. */
export function aaHeldUntil(kept: string | null | undefined, holdExpiresAt: string | null | undefined): string | null {
  if (!kept) return null;
  if (!holdExpiresAt) return kept;
  return Date.parse(holdExpiresAt) > Date.parse(kept) ? holdExpiresAt : kept;
}

/** S262 (AA-957 live): the AA sub-status badge of a line, or null when it would only repeat (or contradict) the line's
 * own status: a cancelled line whose AA booking was cancelled has no sub-status left, and the badge then fell back to
 * "Confirmed by AA" next to "Cancelled". A released / declined / expired line keeps its badge (it says why). */
export function aaBadgeKey(aa: AaBlock, lineStatus: string): string | null {
  if (!aa.pending && lineStatus === "cancelled" && (aa.sub_status == null || (aa.sub_status as string) === "confirmed")) {
    return null;
  }
  return statusKey(aa);
}

/** Every result code the Booking sync can write on a line (api/app/booking/sync.py, proposal_lines.py, the Booking
 * contract's refusal codes): each has an `aa.result.<code>` sentence in EN and VI (tests/cancelledTrip.test.ts). */
export const AA_RESULT_CODES = [
  "sold_out",
  "price_changed",
  "hold_expired",
  "hold_released",
  "hold_not_found",
  "not_in_hold",
  "hold_confirmed",
  "rehold_limit",
  "extend_limit",
  "tour_not_served",
  "unknown_partner",
  "forbidden",
  "invalid",
  "not_found",
  "gave_up",
  "declined",
  "booking_cancelled",
  "cancelled_by_agency",
  "cancelled",
  "supplier_not_confirmed",
  "final_quote_changed",
  "price_option_withdrawn",
  "not_operable",
] as const;

/** The i18n key of a line's AA result code; a code a later Booking version adds reads as a plain refusal, never raw. */
export function aaResultKey(code: string): string {
  return (AA_RESULT_CODES as readonly string[]).includes(code) ? `aa.result.${code}` : "aa.result.other";
}

/** A failed request code that is not AA's answer: no answer for a day (`gave_up`), or the CRM could not reach Booking
 * (the retry classes the sync writes on `crm.aa_request.result_code`: `booking_*` such as `booking_timeout` /
 * `booking_unavailable`, and `token_*` from the sign-in to Booking). Never worded as a refusal. */
export function aaNoAnswer(code: string): boolean {
  return code === "gave_up" || /^(booking|token)_/.test(code);
}

/** The sentence key of a failed AA cancel request (the cancel dialog's pending mode): AA's refusal reads its result
 * sentence; a request AA never answered says so, never "refused". */
export function aaCancelFailedKey(code: string): string {
  if (code === "gave_up") return "aa.result.gave_up";
  if (aaNoAnswer(code)) return "cancelTrip.aaNoAnswer";
  return aaResultKey(code);
}

/** Booking failed the last try and the request waits for the next one (card E: shown, never hidden). */
export function isRetrying(aa: AaBlock): boolean {
  return !!aa.pending && aa.pending.attempts > 0 && !!aa.pending.last_error_class;
}

/** The sell per person (adults + children) below AA's public "from" price: a warning, never a block. Null when it
 * cannot be judged (no sell, no from price, another currency, no paying traveller). */
export function belowFromPrice(
  sell: string,
  currency: string,
  adults: number,
  children: number,
  fromPrice: { amount: string; currency: string } | null,
): boolean | null {
  const people = adults + children;
  const amount = Number(sell.replace(/[\s,]/g, ""));
  if (!fromPrice || fromPrice.currency !== currency || people <= 0 || !sell.trim() || !Number.isFinite(amount)) {
    return null;
  }
  return amount / people < Number(fromPrice.amount);
}

/** A request body for POST trips/{id}/aa-lines from the add form, or a message key of what is wrong. */
export function aaLineBody(form: {
  tourSourceId: string;
  componentId: string;
  componentKind: string;
  departureId: string;
  serviceDate: string;
  nights: string;
  adults: string;
  children: string;
  infants: string;
  currency: string;
  sell: string;
  /** AA-1456: the price option picked on a trip plan line ("" = AA's default; ignored on any other part). */
  priceOptionRef?: string;
}): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const adults = Number(form.adults);
  const children = Number(form.children || "0");
  const infants = Number(form.infants || "0");
  if (!form.tourSourceId || !form.componentId) return { ok: false, error: "aa.error.pickProduct" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.serviceDate)) return { ok: false, error: "aa.error.date" };
  if (![adults, children, infants].every(Number.isInteger) || adults < 1 || adults > 60 || children < 0 || infants < 0) {
    return { ok: false, error: "aa.error.pax" };
  }
  if (!/^[A-Z]{3}$/.test(form.currency)) return { ok: false, error: "aa.error.currency" };
  const nights = form.nights ? Number(form.nights) : null;
  if (form.componentKind === "hotel_room" && (!nights || !Number.isInteger(nights) || nights < 1 || nights > 60)) {
    return { ok: false, error: "aa.error.nights" };
  }
  const sell = form.sell.replace(/[\s,]/g, "");
  if (sell && !/^\d+(\.\d{1,2})?$/.test(sell)) return { ok: false, error: "aa.error.sell" };
  return {
    ok: true,
    body: {
      tour_source_id: form.tourSourceId,
      component_id: form.componentId,
      component_kind: form.componentKind,
      departure_id: form.departureId || null,
      service_date: form.serviceDate,
      nights,
      pax: { adult: adults, child: children, infant: infants },
      currency: form.currency,
      sell_amount: sell || null,
      ...priceOptionPart(form.componentKind, form.priceOptionRef),
    },
  };
}

/** The API's refusal codes of the AA routes -> message keys (lib/i18n.ts aa.error.*). */
const ERRORS = new Set([
  "aa_request_pending",
  "aa_action_not_allowed",
  "deposit_required",
  "use_cancel_flow",
  "trip_closed",
  "aa_tour_not_served",
  "aa_request_invalid",
  "booking_unavailable",
  "booking_not_configured",
  "aa_partner_not_active",
  "aa_product_not_found",
  "role_forbidden",
  "supplier_not_confirmed",
  "invalid_price_option_ref",
]);

export function aaErrorKey(detail: string): string {
  return ERRORS.has(detail) ? `aa.error.${detail}` : "ledger.error.other";
}
