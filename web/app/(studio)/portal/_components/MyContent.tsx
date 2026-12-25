"use client";
// web/app/(studio)/portal/_components/MyContent.tsx
// AA-1338 — My Content is the one place for the agency's pieces: the list with each piece's publish state and action, the
// channels it publishes to, and what Adventure Asia's tour changes ask of live pages (it was three places: My Content,
// Publish and Create). The address opens the matching state: `?view=` (a built-in view), `?channels=open` (the channels
// panel; the old /portal/content/publish lands here with both), `?piece=` (that piece's drawer), #put-back and
// #retired-pages.
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { SPACE } from "@/app/_kit";
import { PublishChannels } from "./PublishChannels";
import { PutBackList } from "./PutBackList";
import { RetiredPagesList } from "./RetiredPagesList";
import { ReviewList } from "./ReviewList";
import { StudioRoleGate } from "./StudioRoleGate";

function MyContentState({ channelsOpen }: { channelsOpen: boolean }) {
  const [open, setOpen] = useState(channelsOpen);
  const qc = useQueryClient();
  const refreshPieces = () => void qc.invalidateQueries({ queryKey: ["content-reviews"] });
  function connect() {
    setOpen(true);
    document.getElementById("publish-channels")?.scrollIntoView({ block: "start" });
  }
  return (
    <StudioRoleGate testId="my-content-gate">
      <div style={{ display: "flex", flexDirection: "column", gap: SPACE.lg }}>
        {/* AA-1039 (option A): pages moved to draft while their tour was off sale, one "Put back online" each. */}
        <PutBackList onPutBack={refreshPieces} />
        {/* AA-1039 follow-up: live posts about a tour AA no longer offers, one "Move to draft" per WordPress page. */}
        <RetiredPagesList onMoved={refreshPieces} />
        <PublishChannels open={open} onToggle={setOpen} />
        <ReviewList onConnect={connect} />
      </div>
    </StudioRoleGate>
  );
}

export function MyContent() {
  const params = useSearchParams();
  // A link to another state of this page (the bell, ⌘K) starts it afresh: the state is read from the address once.
  return <MyContentState key={params.toString()} channelsOpen={params.get("channels") === "open"} />;
}
