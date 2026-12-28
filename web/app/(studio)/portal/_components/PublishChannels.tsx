"use client";
// web/app/(studio)/portal/_components/PublishChannels.tsx
// AA-1338 — "Where your posts go" in My Content (it was the top of the Publish page): one line says which channels are
// connected; opened, it shows each channel's connect form (first connect stays inline, AA-456 Option 3+2) or its
// one-line summary with the way to Account › Integrations (AA-761). The channel forms carry their own owner-only gate.
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button, K, SPACE, Section, TYPE, useT } from "@/app/_kit";
import { PAGES_MESSAGES } from "../content/content.messages";
import { ConnectionSummary } from "./ConnectionSummary";
import { FacebookConnectForm, useFacebookStatus } from "./FacebookConnect";
import { SectionSkeleton } from "./SectionSkeleton";
import { WordPressConnectForm, useWordPressStatus } from "./WordPressConnect";
import { PUBLISH_MESSAGES } from "./publish.messages";

const PANEL_ID = "publish-channels";

export function PublishChannels({ open, onToggle }: { open: boolean; onToggle: (open: boolean) => void }) {
  const t = useT(PUBLISH_MESSAGES);
  const p = useT(PAGES_MESSAGES);
  const wp = useWordPressStatus();
  const fb = useFacebookStatus();
  const line = (channel: string, connected: boolean) => t(connected ? "channelConnected" : "channelNotConnected", channel);
  const Icon = open ? ChevronUp : ChevronDown;
  return (
    <div id={PANEL_ID}>
      <Section
        testId="publish-channels"
        title={t("channelsTitle")}
        padded={open}
        description={wp.loading || fb.loading ? t("channelsLoading")
          : [line(p("wordpress"), !!wp.status?.connected), line(p("facebookPage"), !!fb.status?.connected)].join(" · ")}
        actions={
          <Button size="sm" variant="ghost" testId="publish-channels-toggle" aria-expanded={open} onClick={() => onToggle(!open)}>
            <Icon size={13} aria-hidden /> {open ? t("hideChannels") : t("showChannels")}
          </Button>
        }
      >
        {open && <Channels wp={wp} fb={fb} />}
      </Section>
    </div>
  );
}

function Channels({ wp, fb }: { wp: ReturnType<typeof useWordPressStatus>; fb: ReturnType<typeof useFacebookStatus> }) {
  const t = useT(PAGES_MESSAGES);
  return (
    <div style={{
      display: "grid", gap: SPACE.lg, alignItems: "start", color: K.body, fontSize: TYPE.small,
      gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
    }}>
      {wp.loading && !wp.status ? <SectionSkeleton label={t("loadingWp")} />
        : wp.status?.connected
          ? <ConnectionSummary channel={t("wordpress")} target={wp.status.site_url} status={wp.status} testId="publish-wp-summary" />
          : <WordPressConnectForm onConnected={wp.refresh} />}
      {fb.loading && !fb.status ? <SectionSkeleton label={t("loadingFb")} />
        : fb.status?.connected
          ? <ConnectionSummary channel={t("facebookPage")} target={fb.status.page_id ? t("fbPage", fb.status.page_id) : null} status={fb.status} testId="publish-fb-summary" />
          : <FacebookConnectForm onConnected={fb.refresh} />}
    </div>
  );
}
