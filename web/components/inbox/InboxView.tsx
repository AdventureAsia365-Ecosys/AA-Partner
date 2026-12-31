"use client";
// web/components/inbox/InboxView.tsx — AA-1333: the Inbox: the list of conversations and the open one beside it (from
// 1024 px; below that one of the two, app/globals.css data-inbox). The open conversation is `c` in the URL, so Back, a
// reload and a link keep it; opening one does not read the list again (the History API, which Next's useSearchParams
// follows). Nothing opens by itself: each opened conversation is decrypted and written to the access log.
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { K, RADIUS, SPACE } from "@/app/_kit";
import { InboxFilters } from "@/components/inbox/InboxFilters";
import { InboxList } from "@/components/inbox/InboxList";
import { LeftMessages, type LeftItem } from "@/components/inbox/LeftMessages";
import { BackToList, NothingOpen, ReadingPane } from "@/components/inbox/ReadingPane";
import { LoadErrorRefresh } from "@/components/LoadErrorRefresh";
import { PageTitle } from "@/components/PageTitle";
import type { DateLocale } from "@/lib/dates";
import { t, type Lang } from "@/lib/i18n";
import { openConversation, openHref, type InboxPage, type InboxQuery, type LeftMessage } from "@/lib/inbox";
import type { SavedReply } from "@/lib/mail";

/** Which conversation is open, read from the URL; opening and closing write it there. */
function useOpenConversation() {
  const search = useSearchParams();
  const openId = openConversation(search.get("c"));
  const list = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const last = useRef(openId);
  // The keyboard and a screen reader follow into the conversation that was opened, and back to its row in the list.
  useEffect(() => {
    const before = last.current;
    last.current = openId;
    if (openId && openId !== before) pane.current?.focus({ preventScroll: true });
    if (before && !openId) list.current?.querySelector<HTMLElement>(`[data-conversation="${before}"]`)?.focus();
  }, [openId]);
  const show = (conversationId: string | null) => {
    if (conversationId === openId) return;
    window.history.pushState(null, "", openHref(search.toString(), conversationId));
    if (conversationId) document.documentElement.scrollTop = 0;
  };
  return { openId, list, pane, show };
}

/** The messages still on their way after their conversation was left, and `rev`: the open conversation is read again
 *  when one of them comes back to it. */
function useLeftMessages(openId: string | null) {
  const router = useRouter();
  const [items, setItems] = useState<LeftItem[]>([]);
  const [rev, setRev] = useState(0);
  const now = useRef(openId);
  useLayoutEffect(() => {
    now.current = openId;
  });
  const drop = useCallback((messageId: string) => setItems((old) => old.filter((i) => i.message.messageId !== messageId)), []);
  const again = (conversationId: string) => {
    if (now.current === conversationId) setRev((n) => n + 1);
  };
  return {
    items,
    rev,
    drop,
    left: (message: LeftMessage, name: string) => {
      setItems((old) => [...old.filter((i) => i.message.messageId !== message.messageId), { message, name }]);
      // Its composer may be open again with the words that have just gone.
      if (message.state === "sending" && message.text) again(message.conversationId);
    },
    gone: useCallback((messageId: string) => {
      drop(messageId);
      router.refresh();
    }, [drop, router]),
    undone: (conversationId: string) => again(conversationId),
  };
}

export function InboxView({ query, page, savedReplies, role, lang, locale }: {
  query: InboxQuery;
  /** Null: the list could not be read. */
  page: InboxPage | null;
  savedReplies: SavedReply[];
  role: string;
  lang: Lang;
  locale: DateLocale;
}) {
  const router = useRouter();
  const { openId, list, pane, show } = useOpenConversation();
  const { items, rev, drop, left, gone, undone } = useLeftMessages(openId);
  const row = page?.conversations.find((c) => c.conversation_id === openId);
  const openLeft = (item: string) => {
    for (const i of items) if (i.message.conversationId === item && i.message.state === "refused") drop(i.message.messageId);
    show(item);
  };
  return (
    <div data-inbox="page" data-open={openId ? "" : undefined} data-testid="crm-inbox">
      <div data-inbox="head" style={{ marginBottom: SPACE.lg }}>
        <PageTitle title={t(lang, "inbox.title")} subtitle={t(lang, "inbox.subtitle")} />
        <InboxFilters query={query} lang={lang} />
      </div>
      <LeftMessages items={items} lang={lang} onGone={gone} onDismiss={drop} onUndone={undone} onOpen={openLeft} />
      <div data-inbox="panes">
        <div data-inbox="list" ref={list}>
          {page ? (
            <InboxList page={page} query={query} openId={openId} onOpen={show} lang={lang} locale={locale} />
          ) : (
            <LoadErrorRefresh what={t(lang, "inbox.what")} testId="inbox-error" />
          )}
        </div>
        <div
          data-inbox="pane"
          style={{ gap: SPACE.sm, background: K.card, border: `1px solid ${K.line}`, borderRadius: RADIUS.lg, padding: SPACE.lg, boxSizing: "border-box" }}
        >
          {openId ? (
            <>
              <BackToList onBack={() => show(null)} lang={lang} />
              <div ref={pane} tabIndex={-1} style={{ flex: 1, minHeight: 0, outline: "none" }}>
                <ReadingPane
                  key={`${openId}:${rev}`}
                  conversationId={openId}
                  supplierName={row?.supplier_name ?? null}
                  onLeft={left}
                  onLinked={() => router.refresh()}
                  role={role}
                  savedReplies={savedReplies}
                  lang={lang}
                  locale={locale}
                />
              </div>
            </>
          ) : (
            <NothingOpen lang={lang} />
          )}
        </div>
      </div>
    </div>
  );
}
