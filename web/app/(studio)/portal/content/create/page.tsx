"use client";
// web/app/(studio)/portal/content/create/page.tsx — AA-1338: the Create workspace of My Content. /portal/create,
// /portal/create/social and /portal/create/article answer 308 here (next.config.ts) with the matching ?type=.
// The Suspense boundary is for useSearchParams: `next build` needs it to prerender the route.
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { createKind } from "@/lib/studio/createKind";
import { CreateWorkspace } from "../../_components/CreateWorkspace";

function CreateFromAddress() {
  return <CreateWorkspace kind={createKind(useSearchParams())} />;
}

export default function CreatePage() {
  return (
    <Suspense>
      <CreateFromAddress />
    </Suspense>
  );
}
