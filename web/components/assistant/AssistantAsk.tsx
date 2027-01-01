"use client";
// web/components/assistant/AssistantAsk.tsx
// AA-704 (root ADR 0026) — the "Ask" button of the agency top bar (app/_kit/local/AgencyTopbar.tsx, slot `assistant`), on
// CRM and Content studio pages. Nothing is rendered until GET /api/assistant says the assistant is on for this member, so
// it is absent while switched off, on an error and for a person without a CRM role. The panel (AssistantPanel.tsx) is
// loaded on the first open and drawn in the body: the top bar is a stacking context of its own, under the sidebar.
import dynamic from "next/dynamic";
import { MessageCircleQuestion } from "lucide-react";
import { createPortal } from "react-dom";
import { Button, useT } from "@/app/_kit";
import type { AssistantArea } from "@/lib/assistant/page";
import { ASSISTANT_MESSAGES } from "@/lib/i18nAssistant";
import { LoadFailed } from "./LoadFailed";
import { useAssistant } from "./useAssistant";

// A page left open over a deploy asks for a file that is gone: say so in the panel, never break the page.
const AssistantPanel = dynamic(
  () => import("./AssistantPanel").then((m) => m.AssistantPanel).catch(() => LoadFailed),
  { ssr: false },
);

export function AskButton({ onClick, expanded }: { onClick: () => void; expanded: boolean }) {
  const t = useT(ASSISTANT_MESSAGES);
  return (
    <Button variant="ghost" size="sm" testId="assistant-open" ariaLabel={t("open")} aria-haspopup="dialog" aria-expanded={expanded}
      onClick={onClick} style={{ minHeight: 32 }}>
      <MessageCircleQuestion size={16} aria-hidden />
      <span data-agency="assistant-label">{t("ask")}</span>
    </Button>
  );
}

export function AssistantAsk({ area, owner, studioOrigin }: {
  area: AssistantArea;
  /** The member owns the agency in the CRM: they are told where the AI settings are. */
  owner: boolean;
  /** Where the Content studio is served, "" on this host (lib/agencyMenu.ts studioOriginOf). */
  studioOrigin: string;
}) {
  const a = useAssistant(area);
  if (!a.setup) return null;
  return (
    <>
      <AskButton onClick={a.openPanel} expanded={a.open} />
      {a.open && a.page && createPortal(
        <AssistantPanel
          page={a.page}
          owner={owner}
          studioOrigin={studioOrigin}
          maxChars={a.setup.maxQuestionChars}
          retentionDays={a.setup.retentionDays}
          text={a.text}
          onText={a.setText}
          phase={a.phase}
          onSend={() => void a.send()}
          onClose={a.close}
        />,
        document.body,
      )}
    </>
  );
}
