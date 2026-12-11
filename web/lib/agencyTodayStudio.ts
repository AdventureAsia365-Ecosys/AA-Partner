// web/lib/agencyTodayStudio.ts
// AA-1395 — the studio rows of the agency Today (lib/agencyToday.ts studioQueues): the person's Content studio pieces,
// read in the browser through the studio BFF they already use (app/api/tenant: the CIS studio token bound to this
// sign-in, minted on demand; the lib/searchContent.ts pattern). Only when the studio token's tenant is the CRM agency
// Home shows: a person with several studios never sees another agency's pieces here. Any failure (no studio, CIS
// down, another tenant) is null: the strip shows the CRM rows and the studio chip says it did not answer.

import type { StudioPieceLike } from "./agencyToday";

async function readJson<T>(path: string, fetchImpl: typeof fetch): Promise<T | null> {
  try {
    const res = await fetchImpl(path, { credentials: "same-origin", headers: { Accept: "application/json" } });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** The person's studio pieces of agency `tenantId`; [] for another agency's studio; null when a read failed. */
export async function readStudioPieces(tenantId: string, fetchImpl: typeof fetch = fetch): Promise<StudioPieceLike[] | null> {
  const me = await readJson<{ tenant_id?: string }>("/api/tenant/me", fetchImpl);
  if (!me) return null;
  if (!tenantId || me.tenant_id !== tenantId) return [];
  const list = await readJson<{ data?: StudioPieceLike[] }>("/api/tenant/v1/content-writing/reviews", fetchImpl);
  if (!list) return null;
  return Array.isArray(list.data) ? list.data : [];
}
