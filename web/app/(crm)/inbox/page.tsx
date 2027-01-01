// web/app/(crm)/inbox/page.tsx — Inbox (AA-945, card CRM-17; AA-1333): every conversation of the agency in one list, who
// waits for a reply first, with the open one read and answered beside it (components/inbox/InboxView.tsx). The URL holds
// the view, the filters, the page and the open conversation (lib/inbox.ts).
import { InboxView } from "@/components/inbox/InboxView";
import { crmCall } from "@/lib/crmApi";
import { tabContext } from "@/lib/crmContext";
import { inboxApiQuery, parseInboxQuery, type InboxPage as InboxList } from "@/lib/inbox";
import { unmatchedKeptDays, type LifecycleView } from "@/lib/lifecycle";
import type { SavedReply } from "@/lib/mail";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function InboxPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await tabContext("inbox"); // AA-1433: a hidden tab stops here
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const query = parseInboxQuery(await searchParams);
  const [list, replies, rules] = await Promise.all([
    crmCall<InboxList>(ctx.cfg, session, "GET", "conversations", { query: inboxApiQuery(query) }),
    crmCall<{ saved_replies: SavedReply[] }>(ctx.cfg, session, "GET", "saved-replies"),
    // AA-1336: how long unmatched e-mail is kept, said on the list that holds it.
    query.view === "unmatched" ? crmCall<LifecycleView>(ctx.cfg, session, "GET", "lifecycle") : null,
  ]);
  return (
    <InboxView
      query={query}
      page={list.ok ? list.data : null}
      savedReplies={replies.ok ? replies.data.saved_replies : []}
      keptDays={rules?.ok ? unmatchedKeptDays(rules.data) : null}
      role={ctx.role}
      lang={ctx.lang}
      locale={ctx.locale}
    />
  );
}
