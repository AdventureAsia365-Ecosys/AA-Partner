"use client";
// web/components/clients/ClientHeader.tsx — the client record's one header (AA-1337), laid out like the trip page's: the
// way back, the name, ONE primary action (New trip; Bring back on an archived client) and the rest in the kit row menu;
// under it the archived badge, the owner, the lead source and the tags. The browser tab reads "Client", never the
// name: tab titles stay in the browser history (design v3 §4.4).
import { useRef } from "react";
import { Badge, Button, K, PageHeader, RowMenu, SPACE, TYPE, useHydrated, type RowMenuItem } from "@/app/_kit";
import { NewTripDrawer } from "@/components/pipeline/NewTripDrawer";
import { leadSourceLabel, type ClientProfile } from "@/lib/clients";
import { type Lang, t } from "@/lib/i18n";
import { memberLabel, type Member } from "@/lib/pipeline";
import { tagLabel, type TagLink } from "@/lib/tags";

export function ClientHeader({
  traveler,
  owner,
  tags,
  canArchive,
  busy,
  error,
  lang,
  onEditIdentity,
  onEditProfile,
  onArchive,
  onBringBack,
}: {
  traveler: ClientProfile["traveler"];
  owner: Member | undefined;
  tags: TagLink[];
  /** Owners and agents archive a client and bring one back (the API refuses an assistant). */
  canArchive: boolean;
  busy: boolean;
  error: string | null;
  lang: Lang;
  onEditIdentity: () => void;
  onEditProfile: () => void;
  onArchive: () => Promise<void>;
  onBringBack: () => void;
}) {
  const hydrated = useHydrated();
  const menu = useRef<HTMLSpanElement>(null);
  function archiveFromMenu() {
    // The picked item is gone with the menu: the focus goes back to the menu's button.
    menu.current?.querySelector("button")?.focus();
    void onArchive();
  }
  const items: RowMenuItem[] = [
    { label: t(lang, "clientRecord.editIdentity"), onSelect: onEditIdentity },
    { label: t(lang, "clientRecord.editProfile"), onSelect: onEditProfile },
    ...(canArchive && !traveler.archived ? [{ label: t(lang, "client.archive"), divider: true, disabled: busy, onSelect: archiveFromMenu }] : []),
  ];
  return (
    <header style={{ display: "grid", gap: SPACE.sm, minWidth: 0 }}>
      <PageHeader
        back={{ href: "/clients", label: t(lang, "clients.title") }}
        title={
          <span data-testid="client-name" style={{ overflowWrap: "anywhere" }}>
            {traveler.display_name}
          </span>
        }
        documentTitle={t(lang, "clientRecord.title")}
        section={t(lang, "clients.title")}
        actions={
          <div style={{ display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center" }}>
            <span data-testid="client-primary" style={{ display: "contents" }}>
              {canArchive && traveler.archived ? (
                <Button variant="primary" disabled={busy || !hydrated} onClick={onBringBack}>
                  {t(lang, "client.unarchive")}
                </Button>
              ) : (
                <NewTripDrawer lang={lang} client={{ travelerId: traveler.traveler_id, name: traveler.display_name }} />
              )}
            </span>
            <span ref={menu} style={{ display: "inline-flex" }}>
              <RowMenu items={items} label={t(lang, "clientRecord.menu")} testId="client-menu" />
            </span>
          </div>
        }
      />
      <Facts traveler={traveler} owner={owner} tags={tags} lang={lang} />
      {traveler.archived && <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "client.archivedNote")}</p>}
      {error && (
        <p role="alert" style={{ margin: 0, color: K.danger, fontSize: TYPE.small }}>
          {error}
        </p>
      )}
    </header>
  );
}

/** Under the name: archived or not, who looks after the client, where they came from, their tags. */
function Facts({ traveler, owner, tags, lang }: { traveler: ClientProfile["traveler"]; owner: Member | undefined; tags: TagLink[]; lang: Lang }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center", fontSize: TYPE.small, color: K.muted }}>
      {traveler.archived && <Badge tone="neutral">{t(lang, "clients.archivedBadge")}</Badge>}
      <span>
        {t(lang, "clients.owner")}: <span style={{ color: K.ink }}>{owner ? memberLabel(lang, owner) : t(lang, "pipeline.unassigned")}</span>
      </span>
      {traveler.lead_source && (
        <span>
          {t(lang, "clients.source")}: <span style={{ color: K.ink }}>{leadSourceLabel(lang, traveler.lead_source)}</span>
        </span>
      )}
      {tags.length > 0 && (
        <span data-testid="client-header-tags" style={{ display: "inline-flex", flexWrap: "wrap", gap: SPACE.xs }}>
          {tags.map((x) => (
            <Badge key={x.tag_link_id} tone={x.tone} dot={false}>
              {tagLabel(lang, x)}
            </Badge>
          ))}
        </span>
      )}
    </div>
  );
}
