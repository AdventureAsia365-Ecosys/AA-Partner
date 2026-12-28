"use client";
// web/app/(studio)/portal/content/page.tsx — My Content (AA-501 / AA-614): every piece the tenant wrote, where it came
// from, whether it is ready, and its publishing. AA-759: was /portal/t10-review (308 from the old slug, next.config.ts).
// AA-1338: Publish is a state and an action of each piece here (no page of its own any more), and the header's Create
// opens the one Create workspace.
import { Suspense } from "react";
import { AiNotice, PageHeader, SPACE, useT } from "@/app/_kit";
import { PAGES_MESSAGES } from "./content.messages";
import { CreateLink } from "../_components/CreateLink";
import { MyContent } from "../_components/MyContent";

export default function MyContentPage() {
  const t = useT(PAGES_MESSAGES);
  return (
    // AA-524 — the header is deliberately NOT sticky.
    <div style={{ display: "flex", flexDirection: "column", gap: SPACE.xs }}>
      <PageHeader
        title={t("myContentTitle")}
        description={<>
          {t("myContentSub")}
          {/* AA-819 — AUP notice; covers the list's export and publish too. */}
          <AiNotice variant="publisher" style={{ marginTop: SPACE.sm }} />
        </>}
        actions={<CreateLink />}
      />
      {/* MyContent reads useSearchParams() — needs a Suspense boundary or `next build` fails prerendering this route. */}
      <Suspense>
        <MyContent />
      </Suspense>
    </div>
  );
}
