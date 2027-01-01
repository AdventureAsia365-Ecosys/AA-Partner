"use client";
// web/components/inbox/LinkConversation.tsx — AA-1333: the link of a conversation, set from the Inbox pane: useLink adds
// the missing client or trip (POST /conversations/{id}/link) and then has the pane read the conversation again. LinkTrip:
// a client's thread that is on no trip goes to one of their trips. An unmatched thread: MatchBox.tsx.
import { useState } from "react";
import { Button, K, LoadError, SPACE, TYPE, useHydrated } from "@/app/_kit";
import { bffSend } from "@/lib/bffClient";
import type { ClientProfile } from "@/lib/clients";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { mailErrorKey } from "@/lib/mail";
import { stageLabel } from "@/lib/pipeline";

export type Linked = (what: "client" | "trip") => void;

export function useLink(conversationId: string, lang: Lang, onLinked: Linked) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function link(travelerId: string, tripId?: string) {
    setBusy(true);
    setError(null);
    const res = await bffSend("POST", `conversations/${conversationId}/link`, { traveler_id: travelerId, ...(tripId && { trip_id: tripId }) });
    setBusy(false);
    if (res.ok) onLinked(tripId ? "trip" : "client");
    else setError(t(lang, mailErrorKey(res.detail) as MessageKey));
  }
  return { error, busy, link };
}

export function Problem({ text }: { text: string | null }) {
  if (!text) return null;
  return <p role="alert" style={{ margin: 0, fontSize: TYPE.small, color: K.danger }}>{text}</p>;
}

/** What can be linked, one button each; the box scrolls on its own so the pane keeps its height. */
export function Choices({ rows, busy, lang, testId }: {
  rows: { id: string; text: string; note?: string; name: string; onLink: () => void }[];
  busy: boolean;
  lang: Lang;
  testId: string;
}) {
  return (
    <ul style={{ margin: 0, padding: 0, display: "grid", gap: SPACE.xs, maxHeight: 180, overflowY: "auto" }} data-testid={testId}>
      {rows.map((r) => (
        <li key={r.id} style={{ listStyle: "none", display: "flex", gap: SPACE.sm, alignItems: "center", flexWrap: "wrap", fontSize: TYPE.small }}>
          <span style={{ overflowWrap: "anywhere" }}>{r.text}</span>
          {r.note && <span style={{ color: K.muted }}>{r.note}</span>}
          <Button size="sm" disabled={busy} onClick={r.onLink} aria-label={r.name} testId={`inbox-link-${r.id}`}>
            {t(lang, "inbox.link")}
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function LinkTrip({ conversationId, travelerId, lang, onLinked }: { conversationId: string; travelerId: string; lang: Lang; onLinked: Linked }) {
  const hydrated = useHydrated();
  const [trips, setTrips] = useState<ClientProfile["trips"] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busyRead, setBusyRead] = useState(false);
  const { error, busy, link } = useLink(conversationId, lang, onLinked);

  // Read on the click only: opening a client's record is written to the access log.
  async function readTrips() {
    setBusyRead(true);
    const res = await bffSend<ClientProfile>("GET", `travelers/${travelerId}`);
    setBusyRead(false);
    setFailed(!res.ok);
    if (res.ok) setTrips(res.data.trips);
  }

  if (failed) return <LoadError bare what={t(lang, "inbox.what.trips")} onRetry={() => void readTrips()} retrying={busyRead} testId="inbox-trips-error" />;
  if (!trips) {
    return (
      <Button size="sm" disabled={!hydrated || busyRead} onClick={() => void readTrips()} testId="inbox-link-trip" style={{ justifySelf: "start" }}>
        {t(lang, "inbox.linkTrip")}
      </Button>
    );
  }
  if (trips.length === 0) return <p role="status" style={{ margin: 0, fontSize: TYPE.small, color: K.muted }} data-testid="inbox-no-trips">{t(lang, "inbox.noTrips")}</p>;
  return (
    <>
      <Problem text={error} />
      <Choices
        testId="inbox-trips"
        busy={busy}
        lang={lang}
        rows={trips.map((trip) => ({
          id: trip.trip_id,
          text: trip.title,
          note: stageLabel(lang, trip.stage),
          name: fmt(t(lang, "inbox.linkTripNamed"), { title: trip.title }),
          onLink: () => void link(travelerId, trip.trip_id),
        }))}
      />
    </>
  );
}
