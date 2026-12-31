"use client";
// web/components/inbox/InboxFilters.tsx — AA-1333: which conversations the Inbox lists: the view as link tabs, whose and
// which channel as selects, and the active ones as removable chips. All of it lives in the URL (lib/inbox.ts); a change
// starts the list again from its first page.
import { useRouter } from "next/navigation";
import { FilterChips, Select, SPACE, Tabs } from "@/app/_kit";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import { INBOX_CHANNELS, INBOX_VIEWS, inboxHref, type InboxChannel, type InboxQuery } from "@/lib/inbox";

export function InboxFilters({ query, lang }: { query: InboxQuery; lang: Lang }) {
  const router = useRouter();
  const tr = (key: string) => t(lang, key as MessageKey);
  const go = (changes: Partial<InboxQuery>) => router.push(inboxHref(query, changes));
  const channelName = (channel: InboxChannel) => tr(`msg.channel.${channel}`);
  const chips = [
    ...(query.mine ? [{ id: "mine", label: tr("inbox.whose"), value: tr("inbox.whose.mine") }] : []),
    ...(query.channel ? [{ id: "channel", label: tr("inbox.channel"), value: channelName(query.channel) }] : []),
  ];
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: SPACE.md, alignItems: "center", justifyContent: "space-between", minWidth: 0 }} data-testid="inbox-filters">
      <Tabs
        variant="links"
        ariaLabel={tr("inbox.views")}
        active={query.view}
        tabs={INBOX_VIEWS.map((view) => ({ key: view, label: tr(`inbox.view.${view}`), href: inboxHref(query, { view }) }))}
        testId="inbox-views"
      />
      <div style={{ display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center" }}>
        <Select
          size="sm"
          aria-label={tr("inbox.whose")}
          value={query.mine ? "mine" : ""}
          onChange={(e) => go({ mine: e.currentTarget.value === "mine" })}
          options={[{ value: "", label: tr("inbox.whose.all") }, { value: "mine", label: tr("inbox.whose.mine") }]}
          style={{ width: "auto" }}
          data-testid="inbox-whose"
        />
        <Select
          size="sm"
          aria-label={tr("inbox.channel")}
          value={query.channel ?? ""}
          onChange={(e) => go({ channel: (e.currentTarget.value || null) as InboxChannel | null })}
          options={[{ value: "", label: tr("inbox.channel.all") }, ...INBOX_CHANNELS.map((c) => ({ value: c, label: channelName(c) }))]}
          style={{ width: "auto" }}
          data-testid="inbox-channel"
        />
        <FilterChips
          chips={chips}
          onRemove={(id) => go(id === "mine" ? { mine: false } : { channel: null })}
          onClear={() => go({ mine: false, channel: null })}
          testId="inbox-chips"
        />
      </div>
    </div>
  );
}
