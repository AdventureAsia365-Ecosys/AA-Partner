// web/app/(studio)/portal/_components/catalogApi.ts
// AA-662 PR 3 — My Content (CatalogTab) data layer, used with react-query. Tenant calls go through
// the BFF proxy /api/tenant/* (no reviewer-id header; tenant identity is the session cookie the
// proxy forwards). Plain functions; CatalogTab wires them into useQuery/useMutation.

import { apiGet } from "@/app/_kit";

import type { AiDisclosure, VersionAiMark } from "@/lib/studio/catalogExport";
import { decisionErrorCode, type SiteDecision, type SiteFields } from "@/lib/studio/siteState";

import type { ServedFields } from "./ServedBadge";
import { AI_QUOTA_EXHAUSTED, StudioError, allowanceError, factLockedError } from "./studioError";

/** AA-1372: `site_state` / `site_reason` (SiteFields) say where the version stands on the agency's TripPlanner site. */
export interface Version extends ServedFields, SiteFields {
  id: string;
  version_number: number;
  status: string;
  edit_source: string;
  rewrite_language: string;
  created_at: string;
  edited_at: string | null;
  rewritten_content: string;
  seo_mode: string;
  aa_name: string;
  aa_subtitle: string;
  aa_summary: string;
  aa_highlights: string;
  aa_itineraries: string | null;
  aa_seo_title: string;
  aa_seo_meta: string;
  country: string | null;
  duration: string | null;
  inclusions?: string | null;
  exclusions?: string | null;
  published_tour_id?: string;
  job_status?: string | null;
  /** AA-1126 L1: "ai_quota_exhausted" when the version's job waits because the plan's AI writing allowance for the
   *  month is used up (else null), and the day the allowance resets. Absent before the CIS change is deployed. */
  job_stop_code?: string | null;
  allowance_resets_at?: string | null;
  tour_id?: string;
  /** AA-990: when Adventure Asia last changed the tour's text, and whether that is after this version was made.
   *  Read-only, informational (lib/masterNotice.ts); absent before the CIS change is deployed. */
  master_updated_at?: string | null;
  master_newer?: boolean | null;
  /** AA-1040: the machine-readable AI mark CIS adds to every tenant version read (ai_marking.version_mark); the
   *  CSV / XLSX export writes it into its AI columns (AA-1168, lib/studio/catalogExport.ts). */
  ai?: VersionAiMark | null;
}

// AA-760 — every version, not the first page: My Tours groups versions by tour (latest per tour), the
// sidebar counts tours, Browse Tours and the command palette read the same ["my-versions"] query, so a
// tenant past one page used to lose tours silently (page_size=50 before). The API
// pages by version (page_size ≤ 100, newest first); pages after the first load in parallel, capped at
// MAX_VERSION_PAGES (2,000 versions — far above any tenant today), duplicates dropped by id (a rewrite
// finishing between two page reads shifts rows by one).
const VERSION_PAGE_SIZE = 100;
const MAX_VERSION_PAGES = 20;

type VersionsPage = { data?: Version[]; pagination?: { pages?: number } };

function versionsPage(page: number): Promise<VersionsPage> {
  return apiGet<VersionsPage>(`/api/tenant/v1/tours/my-versions?page=${page}&page_size=${VERSION_PAGE_SIZE}`);
}

export async function fetchMyVersions(): Promise<Version[]> {
  const first = await versionsPage(1);
  const pages = Math.min(Math.max(first.pagination?.pages ?? 1, 1), MAX_VERSION_PAGES);
  const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => versionsPage(i + 2)));
  const seen = new Set<string>();
  const out: Version[] = [];
  for (const v of [first, ...rest].flatMap((p) => p.data ?? [])) {
    if (!seen.has(v.id)) {
      seen.add(v.id);
      out.push(v);
    }
  }
  return out;
}

export function fetchVersionDetail(id: string): Promise<Version> {
  return apiGet<Version>(`/api/tenant/v1/tours/versions/${id}`);
}

/** AA-1168 — the AI disclosure wording in force (CIS setting `cis.content.ai_disclosure`), or null when it cannot be
 *  read (the export then ends with its fallback line; a read failure never blocks an export). */
export function fetchAiDisclosure(): Promise<AiDisclosure | null> {
  return apiGet<AiDisclosure>("/api/tenant/v1/content-writing/ai-disclosure").catch(() => null);
}

export { AI_QUOTA_EXHAUSTED };

export async function retryRewrite(versionId: string): Promise<void> {
  const r = await fetch(`/api/tenant/v1/tours/versions/${versionId}/retry`, { method: "POST" });
  if (!r.ok) {
    throw allowanceError(r.status, await r.json().catch(() => null)) ?? new StudioError("retryFailed", r.status);
  }
}

export async function saveVersionEdit(
  versionId: string,
  editedContent: Record<string, unknown>,
): Promise<{ status: string; new_version_id?: string; version_number?: number }> {
  const r = await fetch(`/api/tenant/v1/tours/versions/${versionId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "edit", edited_content: editedContent }),
  });
  // AA-1144 (D8): CIS keeps the tour facts (days, places, figures, what is or is not included); only the wording changes.
  if (!r.ok) throw factLockedError(r.status, await r.json().catch(() => null)) ?? new StudioError("saveFailed", r.status);
  return r.json();
}

/** AA-1372 — approve ("Show on my site") or reject a finished version (PATCH /v1/tours/versions/{id}). CIS answers a
 *  viewer 403 and an unfinished version 409; both come back as a StudioError in the UI language. */
export async function decideVersion(versionId: string, action: SiteDecision): Promise<{ status: string; version_id: string }> {
  const r = await fetch(`/api/tenant/v1/tours/versions/${versionId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action }),
  });
  if (!r.ok) throw new StudioError(decisionErrorCode(r.status), r.status);
  return r.json();
}

/** POST /v1/tours/pool/{id}/rewrite — returns the new pending version (AA-668: the Writer panel
 *  follows it). 409 = a rewrite of this tour is already running. */
export async function requestRewrite(
  publishedTourId: string,
  rewriteLanguage: string,
): Promise<{ version_id: string; job_id?: string | null }> {
  const r = await fetch(`/api/tenant/v1/tours/pool/${publishedTourId}/rewrite`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rewrite_language: rewriteLanguage || "en-US" }),
  });
  if (r.status === 409) throw new StudioError("rewriteBusy", r.status);
  if (!r.ok) {
    throw allowanceError(r.status, await r.json().catch(() => null)) ?? new StudioError("rewriteRequestFailed", r.status);
  }
  return r.json();
}

// ── writing-state helpers (unchanged semantics from the original CatalogTab) ──
const JOB_ENDED_UNSUCCESSFULLY = ["failed", "cancelled", "stopped_budget"];

export function isAiWriting(
  v: Pick<Version, "status" | "edit_source" | "job_status">,
): boolean {
  return (
    v.status === "pending" &&
    v.edit_source === "ai_generated" &&
    !JOB_ENDED_UNSUCCESSFULLY.includes(v.job_status ?? "")
  );
}

/** AA-1126 L1: the version waits for AI writing allowance (the plan's monthly allowance is used up). It resumes on its
 *  own when the allowance resets or after an upgrade, so the studio shows the reason and an Upgrade link, not Retry. */
export function isAllowanceHeld(v: Pick<Version, "job_stop_code">): boolean {
  return v.job_stop_code === AI_QUOTA_EXHAUSTED;
}

export function isRewriteFailed(
  v: Pick<Version, "status" | "edit_source" | "job_status">,
): boolean {
  return (
    v.status === "failed" ||
    (v.status === "pending" &&
      v.edit_source === "ai_generated" &&
      JOB_ENDED_UNSUCCESSFULLY.includes(v.job_status ?? ""))
  );
}
