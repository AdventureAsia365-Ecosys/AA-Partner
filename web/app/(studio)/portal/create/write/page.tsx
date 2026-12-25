"use client";
// web/app/(studio)/portal/create/write/page.tsx — the deep link into the writer (?resume_request_id=, AA-497): a
// bookmarked or shared "resume" link. AA-1338: it opens the Create workspace on its Write choice instead of a page of
// its own. AngleGateTab reads useSearchParams(), hence the Suspense boundary (`next build` fails without it).
import { Suspense } from "react";
import { CreateWorkspace } from "../../_components/CreateWorkspace";

export default function WritePage() {
  return (
    <Suspense>
      <CreateWorkspace kind="write" />
    </Suspense>
  );
}
