// web/lib/studio/createKind.ts
// AA-1338 — which choice of the Create workspace an address asks for. No React: tests/studio/oneList.test.ts.

export type CreateKind = "social" | "article" | "write";

/** The choice of /portal/content/create: `?type=`, or the writer when the link names a piece being written; Social
 *  Posts for anything else (as /portal/create always opened). */
export function createKind(params: Pick<URLSearchParams, "get">): CreateKind {
  if (params.get("resume_request_id")) return "write";
  const type = params.get("type");
  return type === "article" || type === "write" ? type : "social";
}
