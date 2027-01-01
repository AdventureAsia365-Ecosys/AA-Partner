"use client";
// web/components/inbox/MatchBox.tsx — AA-1333 / AA-1336: an unmatched conversation gets one of three results in the Inbox
// pane. (1) A client the agency has: found by name or e-mail (the term travels in the POST body, never in the URL:
// AA-937) and linked; one of their trips can follow (LinkTrip). (2) A new client with a trip: the New trip drawer with
// the sender's address filled in, then the link; when only the link fails, it alone is offered again, so nothing is
// created twice. (3) Not a client: Delete, or Block sender, both to the trash and both with Undo (owner and agent,
// e-mail only: a STOP sent by SMS / WhatsApp lives on its conversation).
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input, K, KitLink, SPACE, TYPE, useHydrated, useToast } from "@/app/_kit";
import { Choices, Problem, useLink, type Linked } from "@/components/inbox/LinkConversation";
import { NewTripDrawer } from "@/components/pipeline/NewTripDrawer";
import { useConfirm } from "@/components/useConfirm";
import { bffSend } from "@/lib/bffClient";
import type { ClientRow, Directory } from "@/lib/clients";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { latestSender, managesSenders, removalRefusal, tripPrefill } from "@/lib/inbox";
import { mailErrorKey, UNDO_MS, type Thread } from "@/lib/mail";

const line = { margin: 0, fontSize: TYPE.small, color: K.ink } as const;

/** (1) A client the agency has already. */
function FindClient({ busy, link, lang }: { busy: boolean; link: (travelerId: string) => void; lang: Lang }) {
  const hydrated = useHydrated();
  const [found, setFound] = useState<ClientRow[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  async function search(q: string) {
    if (!q.trim()) return;
    const res = await bffSend<Directory>("POST", "travelers/search", { q: q.trim() });
    setFailed(res.ok ? null : t(lang, mailErrorKey(res.detail) as MessageKey));
    setFound(res.ok ? res.data.items : null);
  }

  return (
    <>
      <form action={(data) => void search(String(data.get("q") ?? ""))} style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap", alignItems: "end" }}>
        <Field label={t(lang, "inbox.search")} style={{ flex: "1 1 220px" }}>
          <Input name="q" autoComplete="off" />
        </Field>
        <Button type="submit" disabled={!hydrated} testId="inbox-find">
          {t(lang, "inbox.find")}
        </Button>
      </form>
      <Problem text={failed} />
      {found?.length === 0 && <p role="status" style={{ ...line, color: K.muted }}>{t(lang, "inbox.noClient")}</p>}
      {found && found.length > 0 && (
        <Choices
          testId="inbox-clients"
          busy={busy}
          lang={lang}
          rows={found.map((r) => ({
            id: r.traveler_id,
            text: r.display_name,
            name: fmt(t(lang, "inbox.linkNamed"), { name: r.display_name }),
            onLink: () => link(r.traveler_id),
          }))}
        />
      )}
    </>
  );
}

/** Takes back a Delete or a Block: the conversation leaves the trash, and the sender is unblocked when this block was the
 *  one that blocked them. A 404 is a step that is done already (an earlier try whose answer was lost). */
async function takeBack(conversationId: string, blockedSenderId: string | null): Promise<boolean> {
  const restored = await bffSend("POST", `trash/conversation/${conversationId}/restore`);
  if (!restored.ok && restored.status !== 404) return false;
  if (!blockedSenderId) return true;
  const unblocked = await bffSend("DELETE", `blocked-senders/${blockedSenderId}`);
  return unblocked.ok || unblocked.status === 404;
}

interface Blocked {
  blocked_sender_id: string;
  sender: string;
  /** The address was blocked before: Undo keeps that block. */
  already_blocked: boolean;
  purge_after: string;
}

/** (3) Not a client: the conversation goes to the trash, with its sender blocked or not. */
function NotAClient({ thread, sender, onRemoved, lang, locale }: {
  thread: Thread;
  sender: string | null;
  onRemoved: (conversationId: string) => void;
  lang: Lang;
  locale: DateLocale;
}) {
  const id = thread.conversation_id;
  const router = useRouter();
  const toast = useToast();
  const hydrated = useHydrated();
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  // The pane is gone when Undo is pressed: what it says goes to the toasts, which belong to the shell.
  async function undo(blockedSenderId: string | null) {
    const back = await takeBack(id, blockedSenderId);
    router.refresh();
    if (back) toast.success(t(lang, "inbox.undone"));
    else {
      toast.error(t(lang, "inbox.undoFailed"), {
        action: { label: t(lang, "inbox.undoAgain"), onClick: () => void undo(blockedSenderId) },
      });
    }
  }

  function removed(text: string, blockedSenderId: string | null) {
    onRemoved(id);
    toast.success(text, { duration: UNDO_MS, action: { label: t(lang, "confirm.undo"), onClick: () => void undo(blockedSenderId) } });
  }

  async function remove() {
    setBusy(true);
    setError(null);
    const res = await bffSend<{ purge_after: string }>("DELETE", `conversations/${id}`);
    setBusy(false);
    if (!res.ok) setError(removalRefusal(res.status, res.detail));
    else removed(fmt(t(lang, "inbox.deleted"), { date: formatDate(res.data.purge_after.slice(0, 10), locale) }), null);
  }

  async function block(address: string) {
    const sure = await confirm({
      title: fmt(t(lang, "inbox.block.title"), { address }),
      body: t(lang, "inbox.block.body"),
      confirmLabel: t(lang, "inbox.block"),
      destructive: true,
      testId: "inbox-block-confirm",
    });
    if (sure === null) return;
    setBusy(true);
    setError(null);
    const res = await bffSend<Blocked>("POST", `conversations/${id}/block-sender`);
    setBusy(false);
    if (!res.ok) setError(removalRefusal(res.status, res.detail));
    // The API blocks the sender of the newest message: say so when that is no longer the address the member confirmed.
    else removed(fmt(t(lang, res.data.sender.toLowerCase() === address.toLowerCase() ? "inbox.blocked" : "inbox.blockedOther"), { address: res.data.sender, asked: address }), res.data.already_blocked ? null : res.data.blocked_sender_id);
  }

  return (
    <>
      <Button size="sm" variant="secondary" disabled={!hydrated || busy} onClick={() => void remove()} testId="inbox-delete">
        {t(lang, "inbox.delete")}
      </Button>
      {sender && (
        <Button size="sm" variant="secondary" disabled={!hydrated || busy} onClick={() => void block(sender)} testId="inbox-block">
          {t(lang, "inbox.block")}
        </Button>
      )}
      {error && (
        <div style={{ flexBasis: "100%" }} data-testid="inbox-remove-error">
          <Problem text={t(lang, error)} />
        </div>
      )}
      {dialog}
    </>
  );
}

export function MatchBox({ thread, role, lang, locale, onLinked, onRemoved }: {
  thread: Thread;
  role: string;
  lang: Lang;
  locale: DateLocale;
  onLinked: Linked;
  onRemoved: (conversationId: string) => void;
}) {
  const { error, busy, link } = useLink(thread.conversation_id, lang, onLinked);
  const [created, setCreated] = useState<{ trip_id: string; traveler_id: string } | null>(null);
  const sender = latestSender(thread);
  // On a phone under banners the results and buttons can be taller than what is left: the box scrolls, and the messages keep
  // at least a third of the pane.
  const box = {
    display: "grid", gap: SPACE.sm, borderTop: `1px solid ${K.line}`, paddingTop: SPACE.md, minHeight: 0, maxHeight: "66%", overflowY: "auto",
  } as const;

  if (created) {
    return (
      <div style={box} data-testid="inbox-created">
        <p role="status" style={line}>{t(lang, error ? "inbox.createdNotLinked" : "inbox.linking")}</p>
        <Problem text={error} />
        {error && (
          <div style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap", alignItems: "center", fontSize: TYPE.small }}>
            <Button size="sm" disabled={busy} onClick={() => void link(created.traveler_id, created.trip_id)} testId="inbox-link-again">
              {t(lang, "inbox.linkAgain")}
            </Button>
            <KitLink look="inline" href={`/pipeline/${created.trip_id}`}>{t(lang, "inbox.openTrip")}</KitLink>
          </div>
        )}
      </div>
    );
  }
  return (
    <div style={box} data-testid="inbox-match">
      <p style={line}>{t(lang, "inbox.noReply.unmatched")}</p>
      <FindClient busy={busy} link={(travelerId) => void link(travelerId)} lang={lang} />
      <Problem text={error} />
      <div style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap", alignItems: "center" }}>
        <NewTripDrawer
          lang={lang}
          size="sm"
          variant="secondary"
          label={t(lang, "inbox.newClient")}
          prefill={tripPrefill(thread.channel, sender)}
          onCreated={(made) => {
            setCreated(made);
            void link(made.traveler_id, made.trip_id);
          }}
        />
        {thread.channel === "email" && managesSenders(role) && (
          <NotAClient thread={thread} sender={sender} onRemoved={onRemoved} lang={lang} locale={locale} />
        )}
      </div>
    </div>
  );
}
