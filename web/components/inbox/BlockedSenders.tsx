"use client";
// web/components/inbox/BlockedSenders.tsx — AA-1336: the addresses whose unmatched e-mail the agency does not keep, under
// the "Not matched" list, each with Unblock (owner and agent). Read on a click only: every read opens the addresses and
// writes one list_view event.
import { useState } from "react";
import { Button, K, LoadError, SPACE, TYPE, useHydrated, useToast } from "@/app/_kit";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang } from "@/lib/i18n";

interface BlockedSender {
  blocked_sender_id: string;
  sender: string;
  blocked_at: string;
}

interface BlockedPage {
  blocked_senders: BlockedSender[];
  total: number;
}

const small = { margin: 0, fontSize: TYPE.small, color: K.muted } as const;

/** The list while it is open (`page`), what failed, and the two calls. */
function useBlocked(lang: Lang) {
  const toast = useToast();
  const [page, setPage] = useState<BlockedPage | null>(null);
  const [failed, setFailed] = useState<"read" | "unblock" | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = page?.blocked_senders ?? [];

  /** The next addresses after the ones shown; the first read starts at none. */
  async function read() {
    setBusy(true);
    const res = await bffSend<BlockedPage>("GET", `blocked-senders?offset=${rows.length}`);
    setBusy(false);
    setFailed(res.ok ? null : "read");
    if (res.ok) setPage({ total: res.data.total, blocked_senders: [...rows, ...res.data.blocked_senders] });
  }

  async function unblock(row: BlockedSender) {
    setBusy(true);
    const res = await bffSend("DELETE", `blocked-senders/${row.blocked_sender_id}`);
    setBusy(false);
    const done = res.ok || res.status === 404; // 404: somebody unblocked them a moment ago
    setFailed(done ? null : "unblock");
    if (!done) return;
    setPage((old) => old && { total: old.total - 1, blocked_senders: old.blocked_senders.filter((r) => r !== row) });
    toast.success(fmt(t(lang, "inbox.unblocked"), { address: row.sender }));
  }

  return { page, failed, busy, read, unblock, hide: () => setPage(null) };
}

/** The addresses read so far, and the next ones on a click. */
function Addresses({ page, busy, onUnblock, onMore, lang, locale }: {
  page: BlockedPage;
  busy: boolean;
  onUnblock: (row: BlockedSender) => void;
  onMore: () => void;
  lang: Lang;
  locale: DateLocale;
}) {
  const rows = page.blocked_senders;
  if (rows.length === 0) return <p role="status" style={small}>{t(lang, "inbox.blockedNone")}</p>;
  return (
    <>
      <ul style={{ margin: 0, padding: 0, display: "grid", gap: SPACE.sm, width: "100%" }}>
        {rows.map((r) => (
          <li key={r.blocked_sender_id} style={{ listStyle: "none", display: "flex", gap: SPACE.sm, alignItems: "center", flexWrap: "wrap", fontSize: TYPE.small }}>
            <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>{r.sender}</span>
            <span style={{ color: K.muted }}>{formatDate(r.blocked_at.slice(0, 10), locale)}</span>
            <Button size="sm" disabled={busy} onClick={() => onUnblock(r)} testId={`inbox-unblock-${r.blocked_sender_id}`}
              aria-label={fmt(t(lang, "inbox.unblockNamed"), { address: r.sender })}>
              {t(lang, "inbox.unblock")}
            </Button>
          </li>
        ))}
      </ul>
      {rows.length < page.total && (
        <Button size="sm" disabled={busy} onClick={onMore} testId="inbox-blocked-more">{t(lang, "inbox.blockedMore")}</Button>
      )}
    </>
  );
}

export function BlockedSenders({ lang, locale }: { lang: Lang; locale: DateLocale }) {
  const hydrated = useHydrated();
  const { page, failed, busy, read, unblock, hide } = useBlocked(lang);
  return (
    <section aria-label={t(lang, "inbox.blockedList")} data-testid="inbox-blocked" style={{ display: "grid", gap: SPACE.sm, justifyItems: "start" }}>
      <Button size="sm" variant="ghost" disabled={!hydrated || busy} aria-expanded={page !== null} testId="inbox-blocked-open"
        onClick={() => (page ? hide() : void read())}>
        {t(lang, page ? "inbox.blockedHide" : "inbox.blockedList")}
      </Button>
      {failed === "read" && <LoadError bare what={t(lang, "inbox.what.blocked")} onRetry={() => void read()} retrying={busy} testId="inbox-blocked-error" />}
      {page && <Addresses page={page} busy={busy} onUnblock={(r) => void unblock(r)} onMore={() => void read()} lang={lang} locale={locale} />}
      {failed === "unblock" && <p role="alert" style={{ ...small, color: K.danger }}>{t(lang, "inbox.unblockFailed")}</p>}
    </section>
  );
}
