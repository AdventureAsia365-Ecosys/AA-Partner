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

export function BlockedSenders({ lang, locale }: { lang: Lang; locale: DateLocale }) {
  const toast = useToast();
  const hydrated = useHydrated();
  const [page, setPage] = useState<BlockedPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState(false);
  const rows = page?.blocked_senders ?? [];

  /** The next addresses after the ones shown; the first read starts at none. */
  async function read() {
    setBusy(true);
    const res = await bffSend<BlockedPage>("GET", `blocked-senders?offset=${rows.length}`);
    setBusy(false);
    setFailed(!res.ok);
    if (res.ok) setPage({ total: res.data.total, blocked_senders: [...rows, ...res.data.blocked_senders] });
  }

  async function unblock(row: BlockedSender) {
    setBusy(true);
    setRefused(false);
    const res = await bffSend("DELETE", `blocked-senders/${row.blocked_sender_id}`);
    setBusy(false);
    if (!res.ok && res.status !== 404) { // 404: somebody unblocked them a moment ago
      setRefused(true);
      return;
    }
    setPage({ total: (page?.total ?? 1) - 1, blocked_senders: rows.filter((r) => r.blocked_sender_id !== row.blocked_sender_id) });
    toast.success(fmt(t(lang, "inbox.unblocked"), { address: row.sender }));
  }

  return (
    <section aria-label={t(lang, "inbox.blockedList")} data-testid="inbox-blocked" style={{ display: "grid", gap: SPACE.sm, justifyItems: "start" }}>
      <Button size="sm" variant="ghost" disabled={!hydrated || busy} aria-expanded={page !== null} testId="inbox-blocked-open"
        onClick={() => (page ? setPage(null) : void read())}>
        {t(lang, page ? "inbox.blockedHide" : "inbox.blockedList")}
      </Button>
      {failed && <LoadError bare what={t(lang, "inbox.what.blocked")} onRetry={() => void read()} retrying={busy} testId="inbox-blocked-error" />}
      {page && rows.length === 0 && <p role="status" style={small}>{t(lang, "inbox.blockedNone")}</p>}
      {rows.length > 0 && (
        <ul style={{ margin: 0, padding: 0, display: "grid", gap: SPACE.sm, width: "100%" }}>
          {rows.map((r) => (
            <li key={r.blocked_sender_id} style={{ listStyle: "none", display: "flex", gap: SPACE.sm, alignItems: "center", flexWrap: "wrap", fontSize: TYPE.small }}>
              <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>{r.sender}</span>
              <span style={{ color: K.muted }}>{formatDate(r.blocked_at.slice(0, 10), locale)}</span>
              <Button size="sm" disabled={busy} onClick={() => void unblock(r)} testId={`inbox-unblock-${r.blocked_sender_id}`}
                aria-label={fmt(t(lang, "inbox.unblockNamed"), { address: r.sender })}>
                {t(lang, "inbox.unblock")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {refused && <p role="alert" style={{ ...small, color: K.danger }}>{t(lang, "inbox.unblockFailed")}</p>}
      {page && rows.length > 0 && rows.length < page.total && (
        <Button size="sm" disabled={busy} onClick={() => void read()} testId="inbox-blocked-more">{t(lang, "inbox.blockedMore")}</Button>
      )}
    </section>
  );
}
