"use client";
// web/app/kit-gallery/AssistantGallery.tsx — AA-704: the agency top bar with the assistant's button, and the panel open in
// one state (static demo data, nothing is asked).
import { useState } from "react";
import { Bell, Search } from "lucide-react";
import { IconButton, K, PageFrame } from "@/app/_kit";
import { AgencyTopbar, type AgencyAccount } from "@/app/_kit/local/AgencyTopbar";
import { AskButton } from "@/components/assistant/AssistantAsk";
import { AssistantPanel } from "@/components/assistant/AssistantPanel";
import { ASSISTANT_STATES, GALLERY_MAX_CHARS, GALLERY_RETENTION_DAYS, type AssistantState } from "./assistantStates";

const ACCOUNT: AgencyAccount = {
  name: "Brackenford Trails", detail: "Owner", settings: null, plan: null, switchHref: null, legal: [], locale: "en-AU",
};

export function AssistantGallery({ state }: { state: AssistantState }) {
  const shown: { closed?: boolean } & (typeof ASSISTANT_STATES)[AssistantState] = ASSISTANT_STATES[state];
  const [open, setOpen] = useState(!shown.closed);
  const [text, setText] = useState(shown.text);
  return (
    <>
      <AgencyTopbar account={ACCOUNT} onOpenMenu={() => {}}
        search={<IconButton label="Search"><Search size={18} /></IconButton>}
        bell={<IconButton label="Notifications"><Bell size={16} /></IconButton>}
        assistant={<AskButton expanded={open} onClick={() => setOpen(true)} />} />
      <PageFrame title="Assistant panel" description="One state of the panel (static demo data).">
        <p style={{ color: K.muted }}>{state}</p>
      </PageFrame>
      {open && (
        <AssistantPanel page={shown.page} owner studioOrigin="" maxChars={GALLERY_MAX_CHARS}
          retentionDays={GALLERY_RETENTION_DAYS} text={text} onText={setText} phase={shown.phase} onSend={() => {}} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
