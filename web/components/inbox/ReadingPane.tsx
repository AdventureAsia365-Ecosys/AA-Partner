"use client";
// web/components/inbox/ReadingPane.tsx — AA-1333: one conversation of the Inbox: who it is with and the trip beside it,
// the whole thread, and the composer of its channel (the trip page's own, components/mail/MessagesPanel.tsx and
// components/messaging/TextMessagesPanel.tsx). The pane reads the thread once and hands it to the composer, because each
// read is written to the access log. A member who cannot reply gets a sentence instead of the composer; an unmatched
// thread gets its three results (MatchBox.tsx).
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Badge, Button, EmptyState, K, KitLink, LoadError, SPACE, TYPE } from "@/app/_kit";
import { LinkTrip, type Linked } from "@/components/inbox/LinkConversation";
import { MatchBox } from "@/components/inbox/MatchBox";
import { MailThread } from "@/components/mail/MessagesPanel";
import { TextThread } from "@/components/messaging/TextMessagesPanel";
import { bffSend, type BffResult } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { draftSaved } from "@/lib/draftSaves";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { isUnmatched, latestSender, noReplyReason, type LeftMessage, type PaneThread } from "@/lib/inbox";
import type { SavedReply, Thread, ThreadFacts } from "@/lib/mail";
import { isTextChannel } from "@/lib/messaging";
import { stageLabel } from "@/lib/pipeline";

interface Reader {
  role: string;
  savedReplies: SavedReply[];
  lang: Lang;
  locale: DateLocale;
}

/** Who the thread is with, in the words of the thread itself; the list knows a supplier's name, the thread does not. */
function threadName(thread: Thread, supplierName: string | null, lang: Lang): string {
  if (thread.facts?.client_name) return thread.facts.client_name;
  if (thread.agency_supplier_id) {
    return supplierName ? fmt(t(lang, "inbox.supplier"), { name: supplierName }) : t(lang, "inbox.supplierUnnamed");
  }
  if (!isUnmatched(thread)) return t(lang, "inbox.clientUnnamed");
  return latestSender(thread) ?? t(lang, "messages.unknownSender");
}

function TripFacts({ tripId, trip, lang, locale }: { tripId: string; trip: NonNullable<ThreadFacts["trip"]>; lang: Lang; locale: DateLocale }) {
  const dates = [trip.start_date, trip.end_date].filter((d) => d !== null).map((d) => formatDate(d, locale));
  return (
    <p data-testid="inbox-trip" style={{ margin: 0, display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center", fontSize: TYPE.small, color: K.muted }}>
      <span style={{ color: K.ink, overflowWrap: "anywhere" }}>{fmt(t(lang, "inbox.trip"), { title: trip.title })}</span>
      <Badge tone="neutral">{stageLabel(lang, trip.stage)}</Badge>
      {dates.length > 0 && <span>{dates.join(" – ")}</span>}
      <KitLink look="inline" href={`/pipeline/${tripId}`}>{t(lang, "inbox.openTrip")}</KitLink>
    </p>
  );
}

function PaneHeader({ thread, name, lang, locale, onLinked }: { thread: Thread; name: string; lang: Lang; locale: DateLocale; onLinked: Linked }) {
  const { traveler_id: client, trip_id: tripId, facts } = thread;
  return (
    <header style={{ display: "grid", gap: SPACE.sm, borderBottom: `1px solid ${K.line}`, paddingBottom: SPACE.md }}>
      <h2 style={{ margin: 0, fontSize: TYPE.h3, overflowWrap: "anywhere" }} data-testid="inbox-with">
        {client && facts?.client_name ? <KitLink look="inline" href={`/clients/${client}`}>{name}</KitLink> : name}
      </h2>
      {tripId && facts?.trip && <TripFacts tripId={tripId} trip={facts.trip} lang={lang} locale={locale} />}
      {client && !tripId && <LinkTrip conversationId={thread.conversation_id} travelerId={client} lang={lang} onLinked={onLinked} />}
    </header>
  );
}

/** The composer's place when this member cannot reply; undefined: the composer stands there. */
function insteadOfComposer(thread: Thread, { role, lang, locale }: Omit<Reader, "savedReplies">, onLinked: Linked, onRemoved: (conversationId: string) => void): ReactNode {
  const reason = noReplyReason(thread, role);
  if (!reason) return undefined;
  if (reason === "unmatched") return <MatchBox thread={thread} role={role} lang={lang} locale={locale} onLinked={onLinked} onRemoved={onRemoved} />;
  return (
    <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted, borderTop: `1px solid ${K.line}`, paddingTop: SPACE.md }} data-testid="inbox-no-reply">
      {t(lang, `inbox.noReply.${reason}`)}
    </p>
  );
}

function Composer({ thread, pane, savedReplies, lang, locale }: { thread: Thread; pane: PaneThread } & Omit<Reader, "role">) {
  const conversationId = thread.conversation_id;
  const closed = thread.facts?.trip?.closed ?? false;
  if (thread.channel && isTextChannel(thread.channel)) {
    return <TextThread target={{ conversationId, channel: thread.channel }} lang={lang} locale={locale} closed={closed} pane={pane} />;
  }
  return <MailThread target={{ conversationId }} savedReplies={savedReplies} lang={lang} locale={locale} closed={closed} pane={pane} />;
}

/** The pane without a thread: still reading, not there, or a failed read. */
function NoThread({ answer, onRetry, lang }: { answer: BffResult<Thread> | null; onRetry: () => void; lang: Lang }) {
  if (!answer || answer.ok) return <p role="status" style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "inbox.loading")}</p>;
  if (answer.status === 404) return <p role="status" data-testid="inbox-not-found" style={{ margin: 0, fontSize: TYPE.small }}>{t(lang, "inbox.notFound")}</p>;
  return <LoadError what={t(lang, "inbox.what.thread")} onRetry={onRetry} testId="inbox-thread-error" />;
}

export function ReadingPane({ conversationId, supplierName, onLeft, onSending, onLinked, onRemoved, role, savedReplies, lang, locale }: Reader & {
  conversationId: string;
  /** From the list, when it shows the conversation. */
  supplierName: string | null;
  onLeft: (message: LeftMessage, name: string) => void;
  onSending: () => void;
  onLinked: () => void;
  /** It went to the trash. */
  onRemoved: (conversationId: string) => void;
}) {
  const [answer, setAnswer] = useState<BffResult<Thread> | null>(null);
  const [tick, setTick] = useState(0);
  const [linked, setLinked] = useState<"client" | "trip" | null>(null);

  useEffect(() => {
    let stopped = false;
    void (async () => {
      const saved = await draftSaved(conversationId);
      if (stopped) return;
      const res: BffResult<Thread> = saved
        ? await bffSend<Thread>("GET", `conversations/${conversationId}/messages`)
        : { ok: false, status: 0, detail: "draft_not_saved" };
      if (!stopped) setAnswer(res);
    })();
    return () => {
      stopped = true;
    };
  }, [conversationId, tick]);

  const again = useCallback(() => setTick((n) => n + 1), []);
  const thread = answer?.ok ? answer.data : null;
  const name = thread ? threadName(thread, supplierName, lang) : "";
  const afterLink = (what: "client" | "trip") => {
    setLinked(what);
    again();
    onLinked();
  };
  return (
    <section aria-label={name || t(lang, "inbox.what.thread")} data-testid="inbox-pane" style={{ display: "flex", flexDirection: "column", gap: SPACE.md, height: "100%", minHeight: 0 }}>
      {!thread && <NoThread answer={answer} onRetry={again} lang={lang} />}
      {thread && (
        <>
          <PaneHeader thread={thread} name={name} lang={lang} locale={locale} onLinked={afterLink} />
          {linked && (
            <p role="status" data-testid="inbox-linked" style={{ margin: 0, fontSize: TYPE.small }}>
              {t(lang, (linked === "trip" ? "inbox.linkedTrip" : "inbox.linked") as MessageKey)}
            </p>
          )}
          <Composer
            thread={thread}
            pane={{ opened: thread, instead: insteadOfComposer(thread, { role, lang, locale }, afterLink, onRemoved), onLeft: (m) => onLeft(m, name), onSending }}
            savedReplies={savedReplies}
            lang={lang}
            locale={locale}
          />
        </>
      )}
    </section>
  );
}

/** The desktop's right side before a conversation is chosen. */
export function NothingOpen({ lang }: { lang: Lang }) {
  return <EmptyState title={t(lang, "inbox.pick")} description={t(lang, "inbox.pick.body")} />;
}

export function BackToList({ onBack, lang }: { onBack: () => void; lang: Lang }) {
  return (
    <div data-inbox="back">
      <Button size="sm" onClick={onBack} testId="inbox-back">{t(lang, "inbox.back")}</Button>
    </div>
  );
}
