// web/lib/peerRows.ts
// AA-1390 (root ADR 0025 decision 6) — what the staff console's Today page and its Apps menu show from
// GET /crm/staff/v1/today/peers: the queues of CIS and Booking that wait for the signed-in person, counted by those
// apps. Pure (tests/aa1390StaffPeers.test.ts). The twin of lib/peerRows.ts in AA-Booking and AA-CIS-App, for two peers.
//
// Rules:
// - The owning app counts; nothing is recounted or guessed. A number that is not known is never 0: a queue without a
//   number is a row "not available", an app that did not answer is a source in error, so the page never says "all clear".
// - Only `none` (no access there) and `disabled` (relay off) are silent on Today. A state the person can act on
//   (link_required, mfa_required) is one row that says so, and the source counts as not answered.
// - Queues with nothing waiting are left out; a key this copy of the registry does not know is dropped (the contract).
// - An app whose admin host is not configured is left out everywhere: there is nothing to open.

import { NEEDS_BANDS, needsTotal, type NeedsBand, type NeedsQueue, type NeedsSource } from "@/app/_kit/core/needsYouNow";
import { t, type Lang, type MessageKey } from "./i18n";

/** The staff BFF path (lib/staffBff.ts). */
export const TODAY_PEERS_PATH = "today/peers";

export const PEER_APPS = ["cis", "booking"] as const;
export type PeerApp = (typeof PEER_APPS)[number];

/** The admin origin of each app (lib/config.ts); "" = not configured. */
export type PeerHosts = Record<PeerApp, string>;

/** One queue of another app, as that app counted it. */
export interface PeerQueue {
  key: string;
  band: string;
  /** null: the owning app could not count it (never shown as 0). */
  counted: number | null;
  late: number | null;
  due_today: number | null;
  available: boolean;
}

export interface PeerCounts {
  app: string;
  /** ok, partial, stale, unavailable, rate_limited, none, link_required, mfa_required, disabled. */
  state: string;
  /** When the CRM last got an answer (ISO). */
  checked_at: string | null;
  age_s: number | null;
  queues: PeerQueue[];
}

export interface TodayPeers {
  peers: PeerCounts[];
}

interface PeerQueueSpec {
  /** Path and query on the owning app's host. */
  path: string;
  countsTowardTotal: boolean;
}

/** The CIS and Booking blocks of docs/contracts/rules/workqueue.registry.v1.json, in its order (the unit test keeps them
 *  in step; the names are the `staff.peers.<app>.<key>` messages). */
export const PEER_QUEUES: Record<PeerApp, Record<string, PeerQueueSpec>> = {
  cis: {
    settings_to_approve: { path: "/admin/platform/settings?pending=1", countsTowardTotal: true },
    compliance_exceptions_to_approve: { path: "/admin/platform/compliance?tab=exceptions", countsTowardTotal: true },
    erasure_to_approve: { path: "/admin/tenants/data-erasure?tab=offboarding", countsTowardTotal: true },
    review_assigned_to_me: { path: "/admin/review?assignee=me", countsTowardTotal: false },
    review_waiting: { path: "/admin/review?policy=none", countsTowardTotal: true },
    content_to_publish: { path: "/admin/today/to-publish", countsTowardTotal: true },
    supply_drafts: { path: "/admin/supply-content?has_draft=1", countsTowardTotal: true },
    supply_no_description: { path: "/admin/supply-content?status=draft", countsTowardTotal: true },
    aa_content_drafts: { path: "/admin/aa-content?status=draft", countsTowardTotal: true },
    compliance_holds: { path: "/admin/tenant-qa/compliance", countsTowardTotal: true },
    ops_open_problems: { path: "/admin/overview", countsTowardTotal: true },
    review_held_by_policy: { path: "/admin/review?policy=elephant_riding", countsTowardTotal: false },
    sent_for_approval: { path: "/admin/today/to-publish?mine=1", countsTowardTotal: false },
    tours_without_cover: { path: "/admin/photos", countsTowardTotal: false },
    s1_decided_for_you: { path: "/admin/review?would_publish=1", countsTowardTotal: false },
  },
  booking: {
    my_open_cases: { path: "/cases?tab=mine", countsTowardTotal: true },
    trip_checks_overdue: { path: "/trip-checks?due=overdue&owner=me", countsTowardTotal: true },
    trip_checks_unassigned: { path: "/trip-checks?due=overdue&owner=none", countsTowardTotal: true },
    b2b_on_request: { path: "/b2b-desk", countsTowardTotal: true },
    supplier_bills_overdue: { path: "/billing?bill_status=open&bill_due=overdue", countsTowardTotal: true },
    supplier_bills_due_soon: { path: "/billing?bill_status=open&bill_due=soon", countsTowardTotal: true },
    agency_invoices_overdue: { path: "/agency-billing?status=overdue", countsTowardTotal: true },
    contracts_ending_soon: { path: "/suppliers?contracts=ending", countsTowardTotal: false },
    supplier_bills_to_approve: { path: "/billing?bill_status=received&approvable=me", countsTowardTotal: true },
    supplier_bills_to_pay: { path: "/billing?bill_status=approved&approvable=me", countsTowardTotal: true },
    agency_payments_to_approve: { path: "/agency-billing?tab=payments&approvable=me", countsTowardTotal: true },
    stop_sales_to_review: { path: "/stop-sales?review=me", countsTowardTotal: true },
    suppliers_to_activate: { path: "/suppliers?status=pending&approvable=me", countsTowardTotal: true },
    billing_changes_to_approve: { path: "/agency-billing?tab=settings&approvable=me", countsTowardTotal: true },
    supplier_bank_to_approve: { path: "/suppliers?bank=pending&approvable=me", countsTowardTotal: true },
    price_versions_to_approve: { path: "/pricing/workbench?pending_versions=me", countsTowardTotal: true },
    addons_to_publish: { path: "/add-ons?approvable=me", countsTowardTotal: true },
    season_changes_to_approve: { path: "/pricing/seasons?approvable=me", countsTowardTotal: true },
    holiday_events_to_approve: { path: "/pricing/holiday-events?approvable=me", countsTowardTotal: true },
    owner_self_approvals: { path: "/audit-log?owner_self_approved=true", countsTowardTotal: false },
    cancellations_contract_mismatch: { path: "/audit-log?action=b2b_cancellation.contract_mismatch", countsTowardTotal: false },
  },
};

/** The page a person opens to clear a state that stops the count. */
const BLOCKED_PATH: Record<PeerApp, string> = { cis: "/admin/my-work", booking: "/today" };
/** The page the Apps menu opens: the app's own Today, which lists what its number counts. */
const HOME_PATH: Record<PeerApp, string> = { cis: "/admin/today", booking: "/today" };
const APP_NAME: Record<PeerApp, string> = { cis: "CIS", booking: "Booking" };

/** What the browser holds of the read. */
export interface PeersRead {
  data: TodayPeers | null;
  isError: boolean;
  isFetching: boolean;
}

/** loading; hidden (no source at all); fresh; old (the last counts, with their time); blocked (one row says why);
 *  failed (no counts). */
export type PeerStatus = "loading" | "hidden" | "fresh" | "old" | "blocked" | "failed";

const STATUS: Partial<Record<string, PeerStatus>> = {
  ok: "fresh",
  partial: "fresh",
  none: "hidden",
  disabled: "hidden",
  link_required: "blocked",
  mfa_required: "blocked",
};

/** The answer when it has the shape the page needs, else null: an empty or foreign body is a failed read. */
export function todayPeersAnswer(data: unknown): TodayPeers | null {
  const peers = (data as Partial<TodayPeers> | null)?.peers;
  const whole = Array.isArray(peers) && peers.every((p) => typeof p?.state === "string" && Array.isArray(p.queues));
  return whole ? { peers } : null;
}

function peerOf(read: PeersRead, app: PeerApp): PeerCounts | undefined {
  return read.data?.peers.find((p) => p.app === app);
}

/** The state of one app on this page. A missing entry or a state this page does not know reads as "did not answer". */
export function peerStatus(read: PeersRead, app: PeerApp): PeerStatus {
  if (!read.data) return read.isError && !read.isFetching ? "failed" : "loading";
  const peer = peerOf(read, app);
  if (!peer) return "failed";
  const status = STATUS[peer.state] ?? (peer.checked_at ? "old" : "failed");
  // The CRM's own read failed on a refresh: what is on screen is the answer of before.
  return read.isError && status === "fresh" ? "old" : status;
}

function hasNumber(q: PeerQueue): boolean {
  return q.available && typeof q.counted === "number";
}

/** The queues of an app the page shows, in the registry's order: something waiting, or no number. */
function shownQueues(read: PeersRead, app: PeerApp): PeerQueue[] {
  const status = peerStatus(read, app);
  if (status !== "fresh" && status !== "old") return [];
  const sent = new Map((peerOf(read, app)?.queues ?? []).map((q) => [q.key, q]));
  return Object.keys(PEER_QUEUES[app])
    .flatMap((key) => sent.get(key) ?? [])
    .filter((q) => !hasNumber(q) || q.counted !== 0);
}

function kitBand(band: string): NeedsBand {
  return (NEEDS_BANDS as readonly string[]).includes(band) ? (band as NeedsBand) : "waiting";
}

function appRows(read: PeersRead, app: PeerApp, host: string, lang: Lang): NeedsQueue[] {
  const named = (key: string) => `${APP_NAME[app]}: ${t(lang, `staff.peers.${key}` as MessageKey)}`;
  const shared = { kind: "queue" as const, source: app, actionLabel: t(lang, "staff.peers.open") };
  if (peerStatus(read, app) === "blocked") {
    const state = peerOf(read, app)!.state;
    return [{ ...shared, id: `${app}:${state}`, band: "waiting", label: named(state), count: null, available: false, href: `${host}${BLOCKED_PATH[app]}` }];
  }
  return shownQueues(read, app).map((q) => ({
    ...shared,
    id: `${app}:${q.key}`,
    band: kitBand(q.band),
    label: named(`${app}.${q.key}`),
    count: hasNumber(q) ? q.counted : null,
    available: hasNumber(q),
    countsTowardTotal: PEER_QUEUES[app][q.key].countsTowardTotal,
    href: `${host}${PEER_QUEUES[app][q.key].path}`,
  }));
}

const configured = (hosts: PeerHosts) => PEER_APPS.filter((app) => hosts[app] !== "");

/** The CIS and Booking rows of the kit list. */
export function peerRows(read: PeersRead, hosts: PeerHosts, lang: Lang): NeedsQueue[] {
  return configured(hosts).flatMap((app) => appRows(read, app, hosts[app], lang));
}

/** CIS and Booking as sources of the kit list; an app the person has nothing to do with (hidden) is none. */
export function peerSources(read: PeersRead, hosts: PeerHosts, onRetry: () => void): NeedsSource[] {
  return configured(hosts).flatMap((app): NeedsSource[] => {
    const status = peerStatus(read, app);
    if (status === "hidden") return [];
    const counted = status === "fresh" || status === "old";
    return [
      {
        id: app,
        label: APP_NAME[app],
        state: status === "loading" ? "loading" : status === "fresh" ? "ok" : "error",
        checkedAt: counted ? (peerOf(read, app)?.checked_at ?? null) : null,
        onRetry,
      },
    ];
  });
}

/** One app of the Apps menu. `total`: the kit total of the same rows Today shows, never a second sum; null = not known
 *  (shown as "–", never 0); undefined = a plain link (the relay is off). */
export interface PeerMenuEntry {
  app: PeerApp;
  href: string;
  total: number | null | undefined;
}

/** The apps of the menu: every configured one except an app that said the person has no access there. */
export function peerMenu(read: PeersRead, hosts: PeerHosts): PeerMenuEntry[] {
  return configured(hosts)
    .filter((app) => peerOf(read, app)?.state !== "none")
    .map((app) => ({ app, href: `${hosts[app]}${HOME_PATH[app]}`, total: menuTotal(read, app) }));
}

function menuTotal(read: PeersRead, app: PeerApp): number | null | undefined {
  if (peerOf(read, app)?.state === "disabled") return undefined;
  const known = peerStatus(read, app) === "fresh" && shownQueues(read, app).every(hasNumber);
  return known ? needsTotal(appRows(read, app, "", "en")).total : null;
}
