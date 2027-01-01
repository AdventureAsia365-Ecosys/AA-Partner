// web/lib/inbox.ts
// AA-1333 — the Inbox: what its URL holds (view, whose, channel, page, the open conversation), the list's shapes
// (GET /crm/v1/conversations?view=, api/app/mail/inbox.py) and the messages that leave the screen while they are on
// their way. Pure: read by the server page and the browser.

import type { ReactNode } from "react";
import type { Conversation, Thread } from "./mail";
import { TEXT_CHANNELS } from "./messaging";
import type { MessageKey } from "./i18n";
import type { NewTripPrefill } from "./newTrip";
import type { Stage } from "./pipeline";
import type { TextDraft } from "./textDrafts";

export const INBOX_PATH = "/inbox";
export const INBOX_VIEWS = ["needs_reply", "all", "unmatched"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];
export const INBOX_CHANNELS = ["email", ...TEXT_CHANNELS] as const;
export type InboxChannel = (typeof INBOX_CHANNELS)[number];

export interface InboxQuery {
  view: InboxView;
  mine: boolean;
  channel: InboxChannel | null;
  cursor: string | null;
}

/** One row of the list: the older lists' fields, and what the Inbox adds. */
export interface InboxRow extends Conversation {
  needs_reply: boolean;
  waiting_since: string | null;
  client_name: string | null;
  trip: { title: string; stage: Stage; start_date: string | null } | null;
}

export interface InboxPage {
  conversations: InboxRow[];
  next_cursor: string | null;
}

type Params = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] : value) ?? "";

/** The list the URL asks for. An unknown value is the default: a mistyped link still opens the Inbox. */
export function parseInboxQuery(params: Params): InboxQuery {
  const channel = first(params.channel) as InboxChannel;
  const view = first(params.view) as InboxView;
  return {
    view: INBOX_VIEWS.includes(view) ? view : "needs_reply",
    mine: first(params.mine) === "true",
    channel: INBOX_CHANNELS.includes(channel) ? channel : null,
    cursor: first(params.cursor) || null,
  };
}

/** What the page asks the API for. */
export function inboxApiQuery(q: InboxQuery): URLSearchParams {
  const out = new URLSearchParams({ view: q.view });
  if (q.mine) out.set("mine", "true");
  if (q.channel) out.set("channel", q.channel);
  if (q.cursor) out.set("cursor", q.cursor);
  return out;
}

/** The Inbox with some filters changed: the first page of that list, with no conversation open. */
export function inboxHref(q: InboxQuery, changes: Partial<InboxQuery> = {}): string {
  const next = inboxApiQuery({ ...q, cursor: null, ...changes });
  if (next.get("view") === "needs_reply") next.delete("view");
  const query = next.toString();
  return query ? `${INBOX_PATH}?${query}` : INBOX_PATH;
}

/** The same list with another conversation open (`c`), or none. */
export function openHref(search: string, conversationId: string | null): string {
  const next = new URLSearchParams(search);
  if (conversationId) next.set("c", conversationId);
  else next.delete("c");
  const query = next.toString();
  return query ? `${INBOX_PATH}?${query}` : INBOX_PATH;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The conversation the URL names; anything that is no id is no conversation (it goes into a request path). */
export function openConversation(value: string | null): string | null {
  return value && UUID.test(value) ? value : null;
}

/** Nobody is linked to the thread: no client, no trip, no supplier. */
export function isUnmatched(thread: Thread): boolean {
  return !thread.traveler_id && !thread.trip_id && !thread.agency_supplier_id;
}

/** Who wrote last from outside: the sender the API blocks and the unmatched list shows; null when the mail names none. */
export function latestSender(thread: Thread): string | null {
  return thread.messages.findLast((m) => m.direction === "in")?.from || null;
}

/** AA-1336: who deletes an unmatched conversation, blocks its sender and sees the blocked ones (api/app/mail/blocked.py). */
export function managesSenders(role: string): boolean {
  return role === "owner" || role === "agent";
}

/** What the New trip drawer starts with for an unmatched thread: the sender's address or number, never a name (the
 *  Inbox stores none), and the channel as the way the client reached the agency. */
export function tripPrefill(channel: string | undefined, sender: string | null): NewTripPrefill {
  if (channel && channel !== "email") {
    return { ...(sender && /^\+\d+$/.test(sender) && { phone: sender }), source: channel === "sms" ? "phone" : channel };
  }
  return { ...(sender && { email: sender }), source: "email" };
}

const REFUSALS = ["conversation_linked", "legal_hold", "sender_is_client", "sender_unknown"] as const;

/** Why a Delete or a Block was refused, as a sentence. */
export function removalRefusal(status: number, detail: string): MessageKey {
  const known = REFUSALS.find((code) => code === detail);
  if (known) return `inbox.refused.${known}`;
  if (status === 404) return "inbox.notFound";
  return status === 403 ? "inbox.refused.role" : "inbox.refused.other";
}

/** Why this member has no composer (`can_reply` false), as the end of a message key; null: they can reply. */
export function noReplyReason(thread: Thread, role: string): "unmatched" | "assistant" | "other" | null {
  if (thread.can_reply !== false) return null;
  if (isUnmatched(thread)) return "unmatched";
  return role === "assistant" ? "assistant" : "other";
}

/** A message whose thread was left before its Undo time ended, or before the answer came: on its way, or refused. A
 *  text message brings its words along, because the API keeps no text drafts. */
export type LeftMessage = { conversationId: string; messageId: string } & (
  | { state: "sending"; until: number; text?: TextDraft }
  | { state: "refused" }
  | { state: "notSaved" } // the last words written there did not reach the API
);

/** A composer inside the Inbox pane: the thread the pane has read already, what stands in the composer's place when this
 *  member cannot reply, where a message goes whose thread is left, and the word that Send was pressed. */
export interface PaneThread {
  opened: Thread;
  instead?: ReactNode;
  onLeft: (message: LeftMessage) => void;
  onSending: () => void;
}
