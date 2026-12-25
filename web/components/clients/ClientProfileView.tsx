"use client";
// web/components/clients/ClientProfileView.tsx — the client record A-07 (AA-937, card CRM-09; design v3 WF-3). AA-1337:
// laid out like the trip page (AA-1329): one header (ClientHeader), then four tabs on the kit Tabs with the open one in
// the URL (?tab=): Overview (identity and contact, trips, tags, consent), Travel profile (bands and codes, health),
// Relationships, Documents. Every tab stays mounted (`hidden`): a tab change keeps an open form and asks the server
// for nothing, so the page still writes one "view" audit event per load. Every identity field, contact detail and
// health code stays masked until a member reveals it with a reason.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SPACE, Tabs, undoableToast, useToast } from "@/app/_kit";
import { ClientHeader } from "@/components/clients/ClientHeader";
import { ClientHealth } from "@/components/clients/ClientHealth";
import { ClientIdentity } from "@/components/clients/ClientIdentity";
import { ClientTravelProfile } from "@/components/clients/ClientTravelProfile";
import { ClientConsent, ClientTrips } from "@/components/clients/ClientTrips";
import type { ClientSend } from "@/components/clients/clientParts";
import { DocumentsPanel } from "@/components/clients/DocumentsPanel";
import { RelationsPanel } from "@/components/clients/RelationsPanel";
import { TagBar } from "@/components/tags/TagBar";
import { bffSend } from "@/lib/bffClient";
import { CLIENT_TAB_PARAM, CLIENT_TABS, clientTabFrom, type ClientTab } from "@/lib/clientRecord";
import type { ClientProfile } from "@/lib/clients";
import type { DateLocale } from "@/lib/dates";
import { fmt, type Lang, type MessageKey, t } from "@/lib/i18n";
import type { Role } from "@/lib/nav";
import type { Member } from "@/lib/pipeline";
import type { TagLink } from "@/lib/tags";

const GRID: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))", gap: SPACE.md, alignItems: "start", minWidth: 0 };
const STACK: React.CSSProperties = { display: "grid", gap: SPACE.md, minWidth: 0 };

/** The words of a refused write. */
function errorKey(status: number, detail: string): MessageKey {
  if (detail === "consent_required") return "clientRecord.consentNeeded";
  if (detail === "already_archived") return "clientRecord.alreadyArchived";
  return status === 409 ? "clients.duplicate" : "clients.error.save";
}

export function ClientProfileView({
  view,
  members,
  role,
  lang,
  locale,
  initialTab = "overview",
}: {
  view: ClientProfile;
  members: Member[];
  role: Role;
  lang: Lang;
  locale: DateLocale;
  /** The tab the URL asked for, read by the server so a link opens on it without a flash. */
  initialTab?: ClientTab;
}) {
  const { traveler } = view;
  const id = traveler.traveler_id;
  const [tab, setTab] = useState<ClientTab>(initialTab);
  // One flag per form: opening one never closes another, so nothing typed is lost.
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [tags, setTags] = useState<TagLink[]>([]);
  const { root, focusLater } = useFocusAfterEdit();
  const { busy, error, send, archive, bringBack } = useClientWrites(traveler, lang);
  const canArchive = role !== "assistant";

  function editIdentity(on: boolean) {
    if (on) setTab("overview");
    else focusLater("overview");
    setEditingIdentity(on);
  }
  function editProfile(on: boolean) {
    if (on) setTab("travel");
    else focusLater("travel");
    setEditingProfile(on);
  }

  return (
    <div ref={root} data-testid="crm-client" style={{ display: "grid", gap: SPACE.md, maxWidth: 1080, minWidth: 0 }}>
      <ClientHeader
        traveler={traveler}
        owner={members.find((m) => m.member_id === traveler.owner_member_id)}
        tags={tags}
        canArchive={canArchive}
        busy={busy}
        error={error}
        lang={lang}
        onEditIdentity={() => editIdentity(true)}
        onEditProfile={() => editProfile(true)}
        onArchive={archive}
        onBringBack={bringBack}
      />
      <Tabs
        variant="underline"
        tabs={CLIENT_TABS.map((k) => ({
          key: k,
          label: <span data-testid={`client-tab-${k}`}>{t(lang, `clientRecord.tab.${k}` as MessageKey)}</span>,
          count: { overview: undefined, travel: undefined, relations: view.relations.length || undefined, documents: view.documents.length || undefined }[k],
        }))}
        active={tab}
        onChange={(k) => setTab(clientTabFrom(k))}
        urlParam={CLIENT_TAB_PARAM}
        ariaLabel={t(lang, "clientRecord.tabs")}
        testId="client-tabs"
      />
      <TabPanel tab="overview" open={tab} lang={lang}>
        <div style={GRID}>
          <ClientIdentity traveler={traveler} editing={editingIdentity} onEditing={editIdentity} send={send} busy={busy} lang={lang} />
          <div style={STACK}>
            <ClientTrips view={view} newTrip={canArchive && traveler.archived} lang={lang} locale={locale} />
            {/* AA-960: the client's tags (agency tags, and the app's "ready to travel again" with its reasons). */}
            <TagBar subject="client" id={id} lang={lang} onLinks={setTags} />
            <ClientConsent consent={view.consent} lang={lang} />
          </div>
        </div>
      </TabPanel>
      <TabPanel tab="travel" open={tab} lang={lang}>
        <div style={GRID}>
          <ClientTravelProfile travelerId={id} profile={view.profile} editing={editingProfile} onEditing={editProfile} send={send} busy={busy} lang={lang} />
          <ClientHealth travelerId={id} onFile={traveler.has_health} consent={view.consent.health_data} send={send} busy={busy} lang={lang} />
        </div>
      </TabPanel>
      <TabPanel tab="relations" open={tab} lang={lang}>
        <RelationsPanel travelerId={id} relations={view.relations} lang={lang} />
      </TabPanel>
      <TabPanel tab="documents" open={tab} lang={lang}>
        <DocumentsPanel documents={view.documents} travelerId={id} role={role} lang={lang} locale={locale} />
      </TabPanel>
    </div>
  );
}

/** One tab's panel; every panel stays mounted (`hidden`), so an open form keeps its state on a tab change. */
function TabPanel({ tab, open, lang, children }: { tab: ClientTab; open: ClientTab; lang: Lang; children: ReactNode }) {
  return (
    <div role="tabpanel" aria-label={t(lang, `clientRecord.tab.${tab}` as MessageKey)} data-testid={`client-panel-${tab}`} hidden={open !== tab}>
      {children}
    </div>
  );
}

/** A closed form gives the focus back to its card's Edit button (the form had it). */
function useFocusAfterEdit() {
  const root = useRef<HTMLDivElement>(null);
  const next = useRef<ClientTab | null>(null);
  useEffect(() => {
    const button = next.current && root.current?.querySelector<HTMLElement>(`[data-client-edit="${next.current}"] button`);
    if (!button) return;
    next.current = null;
    button.focus();
  });
  return { root, focusLater: (card: ClientTab) => void (next.current = card) };
}

/** The record's writes: one at a time, the page re-read after each, a refusal in words for the caller
 * to show (a form beside its Save); and Archive with Undo and Bring back, whose refusal shows under the header. */
function useClientWrites(traveler: ClientProfile["traveler"], lang: Lang) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = traveler.traveler_id;
  const named = (key: MessageKey) => fmt(t(lang, key), { name: traveler.display_name });

  const send: ClientSend = async (method, path, body) => {
    setBusy(true);
    setError(null);
    const res = await bffSend(method, path, body);
    setBusy(false);
    if (!res.ok) {
      if (res.detail === "already_archived") router.refresh();
      return { ok: false, error: res.redirecting ? null : t(lang, errorKey(res.status, res.detail)) };
    }
    router.refresh();
    return { ok: true, error: null };
  };

  async function fromHeader(path: string, body?: unknown): Promise<boolean> {
    const res = await send("POST", path, body);
    setError(res.error);
    return res.ok;
  }

  // AA-1218, AA-1337: archiving stops every message to the client, so it is stored at once (nothing waits for the toast
  // to close); the kit's Undo brings the client back. The outcome of Undo is a toast: the member may be on another page.
  async function archive() {
    if (!(await fromHeader(`travelers/${id}/archive`, { reason: "agent" }))) return;
    undoableToast(toast, named("client.archivedToast"), { undoLabel: t(lang, "confirm.undo"), onCommit: () => {}, onUndo: () => void undoArchive() });
  }

  async function undoArchive() {
    const res = await bffSend("POST", `travelers/${id}/unarchive`);
    if (!res.ok && res.redirecting) return;
    // not_archived: someone brought the client back meanwhile, which is what Undo asked for.
    if (!res.ok && res.detail !== "not_archived") {
      toast.error(named("clientRecord.undoFailed"));
      return;
    }
    toast.success(named("clientRecord.activeAgain"));
    router.refresh();
  }

  return { busy, error, send, archive, bringBack: () => void fromHeader(`travelers/${id}/unarchive`) };
}
