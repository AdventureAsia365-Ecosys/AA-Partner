// web/app/(studio)/portal/_components/reviewListApi.ts
// AA-669 — My Content (t10-review) data layer, used with react-query. Tenant BFF proxy, no extra
// headers (session cookie forwarded by the proxy). Keeps the exact ReviewItem shape AA-501/AA-519
// established and the tenant-safe projection (never gate_ledger/held_reason/repair_log).

import { apiGet, apiSend } from "@/app/_kit";
import type { ServedFields } from "./ServedBadge";
import { exportFileStem, withDocumentTitle, type AtomReplacement, type WithPost } from "@/lib/studio/myContent";
import { channelFailure, StudioError, allowanceError, detailOf } from "./studioError";
import { finalCheckRefusal, publishRequestInit } from "@/lib/studio/publishCheck";

export interface ReviewGoal { key: string; label: string }
export interface ReviewAngle {
  name: string;
  why_it_works: string;
  formula_fit: string;
  best_final_style: string;
}
export interface ReviewAtom {
  text: string;
  activity_type: string | null;
  emotional_hook: string | null;
  season_note: string | null;
}
export interface ReviewTour { name: string; destination: string }
export interface DfsPaaSnapshot {
  relevance: string;
  people_also_ask: string[];
  related_keywords: string[];
}

export type ReadyState = "ready" | "in_progress" | "not_ready";

// AA-986 L3: each review row carries the served state of its tour (badge on Content).
export interface ReviewItem extends ServedFields {
  request_id: string;
  piece_id: string;
  channel: string;
  ready_state: ReadyState;
  content_text: string | null;
  goal: ReviewGoal | null;
  angle: ReviewAngle | null;
  atom: ReviewAtom | null;
  tour: ReviewTour | null;
  dfs_paa_snapshot: DfsPaaSnapshot | null;
  cta: string | null;
  created_at: string | null;
  route_hub_name: string | null;
  route_segment_count: number | null;
  /** AA-669 — the request's live post (CIS joins the newest 'published' publish_log row of any piece of the
   *  request). Optional: absent from a CIS build before AA-669, read as "not published". */
  published_at?: string | null;
  published_url?: string | null;
  /** The piece whose post is live (differs from piece_id when the post shows an earlier version). */
  published_piece_id?: string | null;
  /** AA-990 (CIS D2): the request's part of the tour was rewritten since it was planned — "Write again" is off. */
  atom_replaced?: boolean | null;
  atom_replacement?: AtomReplacement | null;
}

/** One row of GET /v1/publish-log: a post of this workspace, live or taken down (newest first). */
export interface PublishedRow extends ServedFields {
  publish_id: string;
  piece_id: string;
  request_id?: string | null;
  title: string;
  channel: string;
  status: "published" | "unpublished";
  external_url: string | null;
  published_at: string | null;
  unpublished_at: string | null;
  /** AA-986 L3 (ADR 0015 Q3): a post still live about a tour AA no longer serves. AA never removes it on its own;
   *  the tenant's Unpublish does (the real WordPress / Facebook removal). */
  live_post_of_discontinued_tour?: boolean;
}

/** AA-1338 — a row of My Content: the piece with its live post (joinPublishLog). `other_post` marks a live post that
 *  no piece of the list stands for; it has no text here, only its Unpublish. */
export type ContentItem = WithPost<ReviewItem, PublishedRow> & { other_post?: boolean };

/** The key of a list row (an extra live post may share its piece with a row). */
export const contentRowId = (r: ContentItem): string => (r.other_post && r.post ? `post:${r.post.publish_id}` : r.piece_id);

/** A live post outside the list as a row of its own. */
export function otherPostRow(p: PublishedRow): ContentItem {
  return {
    request_id: p.request_id ?? "", piece_id: p.piece_id, channel: p.channel, ready_state: "ready", content_text: null,
    goal: null, angle: { name: p.title, why_it_works: "", formula_fit: "", best_final_style: "" }, atom: null, tour: null,
    dfs_paa_snapshot: null, cta: null, created_at: null, route_hub_name: null, route_segment_count: null,
    published_at: p.published_at, published_url: p.external_url, published_piece_id: p.piece_id,
    served_status: p.served_status, served_reason: p.served_reason, discontinued_at: p.discontinued_at,
    served_notice: p.served_notice, post: p, other_post: true,
  };
}

/** Also the prefix of the put-back and retired-pages keys: refreshing it refreshes them. */
export const PUBLISH_LOG_QUERY_KEY = ["publish-log"] as const;

/** `limit=200` is the most the API gives in one answer, so every live post keeps its Unpublish. */
export function fetchPublishLog(): Promise<PublishedRow[]> {
  return apiGet<{ data?: PublishedRow[] }>("/api/tenant/v1/publish-log?limit=200").then((d) => d.data ?? []);
}

export function unpublishPost(publishId: string): Promise<{ status: string }> {
  return apiSend<{ status: string }>(`/api/tenant/v1/publish-log/${publishId}`, { method: "DELETE" });
}

export function fetchReviews(): Promise<ReviewItem[]> {
  return apiGet<{ data?: ReviewItem[] }>(`/api/tenant/v1/content-writing/reviews`).then(
    (d) => d.data ?? [],
  );
}

export async function savePieceText(pieceId: string, contentText: string): Promise<{ content_text: string }> {
  const r = await fetch(`/api/tenant/v1/content-writing/pieces/${pieceId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content_text: contentText }),
  });
  if (!r.ok) throw new StudioError("saveFailed", r.status);
  return r.json();
}

export interface PublishResult {
  success: boolean;
  status: string;
  external_url: string | null;
  replayed?: boolean;
  last_error?: string | null;
}

/** Channels the publish endpoint supports (api/routers/v1_publish.py _SUPPORTED_CHANNELS). */
export const PUBLISHABLE_CHANNELS: ReadonlySet<string> = new Set(["blog", "facebook"]);

/**
 * Publish one piece (blog/facebook + connected channel). Backend validates eligibility.
 * AA-668 — the endpoint answers 200 with `success: false` when the remote post failed (the row is
 * kept as 'failed' for a retry); that is a failure too, not a publish.
 * AA-1088 — `publishAnyway` sends the account owner's choice for a piece that needs a final read (CIS audits it).
 */
export async function publishPiece(pieceId: string, opts: { publishAnyway?: boolean } = {}): Promise<PublishResult> {
  const r = await fetch(`/api/tenant/v1/publish-log/${pieceId}/publish`, publishRequestInit(!!opts.publishAnyway));
  if (!r.ok) {
    const body = await r.json().catch(() => null);
    // AA-1088 (M3): the final-read refusal reads in the UI language (errors.messages.ts), not CIS's English sentence
    const check = finalCheckRefusal(r.status, body);
    if (check) throw new StudioError(check.canPublishAnyway ? "needsFinalCheckOwner" : "needsFinalCheckEditor", r.status);
    throw new StudioError("publishFailed", r.status, detailOf(body));
  }
  const d: PublishResult = await r.json();
  if (d.success === false) {
    const raw = d.last_error?.trim();
    throw new StudioError(raw ? channelFailure(raw) : "postNotThrough", r.status);
  }
  return d;
}

/**
 * Fetch an export blob for a piece and trigger a browser download. Kept client-side: the file name
 * and the HTML <title> are the piece title (below), which the CIS Content-Disposition does not carry
 * (the tenant BFF passes a checked Content-Disposition and the X-AI-* headers, lib/studio/downloadHeaders.ts).
 * The backend audit-logs each export per tenant/channel (AA-613/AA-614).
 * S251 D5: the file name and, for an HTML page, its <title> are the piece title (lib/myContent.ts pieceTitle), the
 * same title the list and the drawer show; CIS writes a fixed "Blog post" <title>, replaced here.
 */
export async function exportPiece(
  // AA-668 — only these fields are read, so the Writer panel can export a just-written piece too.
  item: Pick<ReviewItem, "piece_id" | "channel"> & { title?: string | null; angle?: { name: string } | null },
  format: "text" | "html",
  mode: "document" | "fragment" = "document",
): Promise<void> {
  const qs = format === "html" ? `format=html&mode=${mode}` : "format=text";
  const r = await fetch(`/api/tenant/v1/content-writing/pieces/${item.piece_id}/export?${qs}`);
  if (!r.ok) throw new StudioError("exportFailed", r.status);
  const title = (item.title || item.angle?.name || "").trim();
  let blob = await r.blob();
  if (format === "html" && mode === "document" && title) {
    blob = new Blob([withDocumentTitle(await blob.text(), title)], { type: blob.type || "text/html" });
  }
  const url = URL.createObjectURL(blob);
  const ext = format === "html" ? (mode === "fragment" ? "fragment.html" : "html") : "txt";
  const a = document.createElement("a");
  a.href = url;
  a.download = `${exportFileStem(title, item.channel || "content")}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * AA-669 — write the piece again (same request, same angle): POST .../requests/{id}/write, 202. The new piece
 * becomes the request's latest (the list shows it as Writing, then Ready); the old one stays in history. Not
 * offered on a published row (lib/myContent.ts regenerateBlock): the tenant unpublishes the live post first. No CTA is sent: the request's (or the brand's) CTA is
 * used, as for the first write. 409 = busy / tour closed, 422 = no CTA anywhere (write it from Create instead).
 */
export async function regeneratePiece(requestId: string): Promise<{ piece_id: string }> {
  const r = await fetch(`/api/tenant/v1/content-writing/requests/${requestId}/write`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!r.ok) {
    if (r.status === 422) throw new StudioError("ctaMissing", r.status);
    const body = await r.json().catch(() => null);
    // AA-1126 L1: 402 ai_quota_exhausted (the plan's AI allowance is used up): the reason + Upgrade, not "failed"
    throw allowanceError(r.status, body) ?? new StudioError("rewriteStartFailed", r.status, detailOf(body));
  }
  return r.json();
}
