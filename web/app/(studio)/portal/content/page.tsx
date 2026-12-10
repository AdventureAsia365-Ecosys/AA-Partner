"use client";
// web/app/(studio)/portal/content/page.tsx — My Content (AA-501 / AA-614): every piece the tenant wrote,
// where it came from and whether it is ready, before publishing.
// AA-759: was /portal/t10-review (308 from the old slug, next.config.ts). Publish is an action of
// this page now (header button → /portal/content/publish), not its own nav item.
// AA-1240: the header's Publish is role-aware (PublishLink): an orange action for an owner or editor, a plain reading
// link for a viewer.
import { Suspense } from "react";
import { AiNotice, PageHeader, useT } from "@/app/_kit";
import { PAGES_MESSAGES } from "./content.messages";
import { ReviewList } from "../_components/ReviewList";
import { PublishLink } from "../_components/PublishLink";

export default function MyContentPage() {
  const t = useT(PAGES_MESSAGES);
  return (
    // AA-524 — the header is deliberately NOT sticky: ReviewList's own StickyBar is the one sticky
    // point (a second sticky header would collide at the same offset inside <main>).
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <PageHeader
        title={t("myContentTitle")}
        description={<>
          {t("myContentSub")}
          {/* AA-819 — AUP notice; covers the list's bulk export/publish too. */}
          <AiNotice variant="publisher" style={{ marginTop: 8 }} />
        </>}
        actions={<PublishLink />}
      />

      {/* ReviewList reads useSearchParams() (?piece= from the write-done popup and ⌘K) — needs a
          Suspense boundary or `next build` fails prerendering this route. */}
      <Suspense>
        <ReviewList />
      </Suspense>
    </div>
  );
}

