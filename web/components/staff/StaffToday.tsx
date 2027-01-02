"use client";
// web/components/staff/StaffToday.tsx — AA-1340: what waits on this staff member over every agency, the kit
// "Needs you now" block on /staff. Read in the browser on open, Refresh and Retry (never polled): the API walks every
// agency, so the page does not wait for it, and a due day is read in the viewer's zone. Counts, times and links only.
// AA-1390: under them what waits for the person in CIS and Booking, counted by those apps (StaffPeers.tsx, lib/peerRows.ts).
// That read starts once the CRM rows settled and never holds them back; its links open the other app in a new tab.
// The rows open pages whose render writes the agencies' access logs, so no link here is prefetched.
import { RefreshCw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, NeedsYouNow, type KitLinkProps, type NeedsSource, type NeedsYouNowProps } from "@/app/_kit";
import { useDisplayZone } from "@/components/useDisplayZone";
import { formatClock, type DateLocale } from "@/lib/dates";
import { t, type Lang } from "@/lib/i18n";
import { staffSend } from "@/lib/staffClient";
import type { StaffGroup } from "@/lib/staffSession";
import { peerRows, peerSources } from "@/lib/peerRows";
import { STAFF_TODAY_PATH, staffNextJob, staffQueues, staffTodayAnswer, type StaffTodayAnswer } from "@/lib/staffToday";
import { useStaffPeers } from "./StaffPeers";

export interface StaffTodayRead {
  state: NeedsSource["state"];
  /** The last answer; a later failed read keeps it. */
  answer: StaffTodayAnswer | null;
  /** When the last read settled (ms); null before the first one. */
  settledAt: number | null;
}

const FIRST: StaffTodayRead = { state: "loading", answer: null, settledAt: null };

function StaffLink(props: KitLinkProps) {
  if (!/^https?:/.test(props.href)) return <Link {...props} prefetch={false} />;
  return <a {...props} target="_blank" rel="noopener noreferrer" />;
}

function useStaffToday(): { read: StaffTodayRead; reload: () => void } {
  const [read, setRead] = useState<StaffTodayRead>(FIRST);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void staffSend<unknown>("GET", STAFF_TODAY_PATH).then((res) => {
      if (!live) return;
      const answer = res.ok ? staffTodayAnswer(res.data) : null;
      const settledAt = Date.now();
      setRead((old) => (answer ? { state: "ok", answer, settledAt } : { state: "error", answer: old.answer, settledAt }));
    });
    return () => {
      live = false;
    };
  }, [attempt]);
  const reload = useCallback(() => {
    setRead((old) => ({ ...old, state: "loading" }));
    setAttempt((n) => n + 1);
  }, []);
  return { read, reload };
}

/** The rows to draw: the last answer's; without one, the skeleton while reading and an empty list after a failure. */
function rowsOf(read: StaffTodayRead, lang: Lang): NeedsYouNowProps["rows"] {
  if (read.answer) return staffQueues(read.answer, lang);
  return read.state === "loading" ? undefined : [];
}

export interface StaffTodayProps {
  groups: readonly StaffGroup[];
  lang: Lang;
  locale: DateLocale;
}

/** The block without its read (the kit gallery draws it with demo rows). */
export function StaffTodayView({ read, onReload, groups, lang, locale }: StaffTodayProps & { read: StaffTodayRead; onReload: () => void }) {
  const zone = useDisplayZone(null);
  const settledAt = read.settledAt ?? 0;
  const peers = useStaffPeers();
  const rows = useMemo(() => {
    const own = rowsOf(read, lang);
    return own && peers ? [...own, ...peerRows(peers.read, peers.hosts, lang)] : own;
  }, [read, peers, lang]);
  const source: NeedsSource = {
    id: "crm", label: t(lang, "today.source.crm"), state: read.state, checkedAt: read.answer?.generated_at ?? null, onRetry: onReload,
  };
  const peerList = peers ? peerSources(peers.read, peers.hosts, peers.reload) : [];
  const refresh = () => {
    onReload();
    peers?.reload();
  };
  return (
    <NeedsYouNow
      rows={rows}
      now={read.answer ? Date.parse(read.answer.generated_at) : settledAt}
      sources={[source, ...peerList]}
      // Against the last read, not the answer: an answer kept from another day then shows its day too.
      clock={(iso) => formatClock(iso, locale, zone, settledAt)}
      nextJob={staffNextJob(groups, lang)}
      actions={
        <Button size="sm" variant="secondary" onClick={refresh} disabled={read.state === "loading"} testId="staff-today-refresh">
          <RefreshCw size={14} aria-hidden /> {t(lang, "staff.today.refresh")}
        </Button>
      }
      reserveRows={4}
      linkAs={StaffLink}
      testId="staff-today"
    />
  );
}

export function StaffToday(props: StaffTodayProps) {
  const { read, reload } = useStaffToday();
  const ask = useStaffPeers()?.ask;
  const settled = read.state !== "loading";
  useEffect(() => {
    if (settled) ask?.();
  }, [settled, ask]);
  return <StaffTodayView {...props} read={read} onReload={reload} />;
}
