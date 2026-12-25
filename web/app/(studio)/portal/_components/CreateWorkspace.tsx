"use client";
// web/app/(studio)/portal/_components/CreateWorkspace.tsx
// AA-1338 — the one Create workspace, inside My Content: social posts, articles and the writer are choices of it (they
// were three pages). Each choice has its own address (lib/studio/createKind.ts), so a reload, a Back and a shared link
// open the same one; /portal/create/write stays a page of its own that opens the "Write" choice.
import Link from "next/link";
import { K, PageHeader, SPACE, TYPE, Tabs, sans, useT } from "@/app/_kit";
import { ROUTES } from "@/app/_kit/local/studio/portalNav";
import type { CreateKind } from "@/lib/studio/createKind";
import { PAGES_MESSAGES } from "../content/content.messages";
import AngleGateTab from "./AngleGateTab";
import PlanningTab from "./PlanningTab";

const SUB = { social: "socialSub", article: "articlesSub", write: "writeSub" } as const satisfies Record<CreateKind, string>;

export function CreateWorkspace({ kind }: { kind: CreateKind }) {
  const t = useT(PAGES_MESSAGES);
  return (
    <div data-testid="create-workspace" data-kind={kind}>
      <PageHeader
        title={t("createTitle")}
        description={t(SUB[kind])}
        actions={
          <Link href={ROUTES.content} data-testid="create-back" style={{
            color: K.accentDeep, fontSize: TYPE.small, fontWeight: 600, textDecoration: "none", whiteSpace: "nowrap", fontFamily: sans,
          }}>
            {t("backToContent")}
          </Link>
        }
      />
      <Tabs
        variant="links"
        linkAs={Link}
        testId="create-choices"
        ariaLabel={t("createChoices")}
        active={kind}
        tabs={[
          { key: "social", label: t("socialTitle"), href: ROUTES.createSocial },
          { key: "article", label: t("articlesTitle"), href: ROUTES.createArticle },
          { key: "write", label: t("writeTitle"), href: ROUTES.createWrite },
        ]}
        style={{ marginBottom: SPACE.lg }}
      />
      {kind === "write" ? <AngleGateTab /> : <PlanningTab key={kind} kind={kind} />}
    </div>
  );
}
