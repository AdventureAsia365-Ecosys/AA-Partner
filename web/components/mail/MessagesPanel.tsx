"use client";
// web/components/mail/MessagesPanel.tsx — the trip workspace's Messages tab (AA-945, card CRM-17): the trip's e-mail
// conversations, one thread at a time (subject, text; the formatted HTML only inside an empty-sandbox iframe), the
// composer with saved replies, a draft saved 3 s after typing stops (PUT messages/drafts/{id}, idempotent), Send with
// a 10-second Undo, and a held message's "On hold: reconnect the mailbox" chip with "Edit and send again".
// MailThread (AA-1333) is the same thread and composer for a trip or for one conversation; MessagesPanel is its trip card.
// `pane` is that thread inside the Inbox: already read, scrolling over a composer that stays in view.
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, K, KitLink, useHydrated, LinkButton, SPACE, TYPE } from "@/app/_kit";
import { ThreadScroll, threadColumn } from "@/components/inbox/ThreadScroll";
import { useTripClosed } from "@/components/pipeline/TripClosed";
import { Panel } from "@/components/PageTitle";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { savingDraft } from "@/lib/draftSaves";
import { fmt, plural, t, type Lang, type MessageKey } from "@/lib/i18n";
import type { PaneThread } from "@/lib/inbox";
import {
  createAutosave,
  htmlFrame,
  mailErrorKey,
  MAX_SUBJECT,
  newDraftId,
  replySubject,
  UNDO_MS,
  type Conversation,
  type MailMessage,
  type SavedReply,
  type Thread,
  type ThreadTarget,
} from "@/lib/mail";

const field: React.CSSProperties = {
  font: "inherit",
  fontSize: 13,
  padding: "6px 8px",
  borderRadius: 8,
  border: `1px solid ${K.line2}`,
  background: K.card,
  color: K.ink,
  boxSizing: "border-box",
  width: "100%",
};

/** "Edit and send again" on a held or failed message this agency wrote. `onEdit` is none when the member cannot write here. */
function EditAgain({ m, lang, onEdit }: { m: MailMessage; lang: Lang; onEdit?: (m: MailMessage) => void }) {
  if (!m.author_member_id || !onEdit) return null;
  return (
    <div>
      <Button size="sm" onClick={() => onEdit(m)}>
        {t(lang, "messages.edit")}
      </Button>
    </div>
  );
}

function MessageItem({
  m,
  lang,
  locale,
  onEdit,
}: {
  m: MailMessage;
  lang: Lang;
  locale: DateLocale;
  /** None when this member cannot write in the thread. */
  onEdit?: (m: MailMessage) => void;
}) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const [formatted, setFormatted] = useState(false);
  const held = m.status === "held_reconnect" || m.status === "failed";
  return (
    <li
      data-testid={`message-${m.message_id}`}
      style={{
        listStyle: "none",
        padding: 10,
        borderRadius: 10,
        border: `1px solid ${K.line2}`,
        background: m.direction === "out" ? K.card : "transparent",
        display: "grid",
        gap: 6,
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 12, color: K.muted }}>
        <span>{m.direction === "in" ? (m.from ?? tr("messages.unknownSender")) : tr("messages.from") + " " + (m.from ?? "")}</span>
        <span>{formatDate(m.occurred_at.slice(0, 10), locale)}</span>
        <span
          data-testid={`message-${m.message_id}-status`}
          style={{ color: held ? K.danger : K.muted, fontWeight: held ? 600 : 400 }}
        >
          {tr(`messages.status.${m.status}`)}
        </span>
        {m.imported && <span>{tr("messages.imported")}</span>}
      </div>
      {m.subject && <strong style={{ fontSize: 13.5 }}>{m.subject}</strong>}
      <div style={{ whiteSpace: "pre-wrap", fontSize: 13, overflowWrap: "anywhere" }}>{m.text}</div>
      {m.html && (
        <div>
          <LinkButton size="sm" weight="regular" onClick={() => setFormatted(!formatted)} style={{ justifySelf: "start" }}>
            {tr("messages.showFormatted")}
          </LinkButton>
          {formatted && (
            // Empty sandbox: opaque origin, no script, no forms, no popups, no cookies (design S10).
            <iframe {...htmlFrame(m.html)} style={{ width: "100%", minHeight: 240, border: `1px solid ${K.line2}`, borderRadius: 8, background: "white" /* the sender's HTML is written for a white page, in both themes */ }} />
          )}
        </div>
      )}
      {m.attachments.length > 0 && (
        <span style={{ fontSize: 12, color: K.muted }}>{plural(lang, "messages.attachments", m.attachments.length)}</span>
      )}
      {m.attachment_notes.map((code, i) => (
        <span key={`${code}-${i}`} style={{ fontSize: 12, color: K.muted }}>
          {tr(`messages.note.${code}`)}
        </span>
      ))}
      {held && <EditAgain m={m} lang={lang} onEdit={onEdit} />}
    </li>
  );
}

/** The trip's e-mail threads, when there are several. */
function ThreadPicker({
  conversations,
  selected,
  disabled,
  lang,
  locale,
  onChoose,
}: {
  conversations: Conversation[];
  selected: string | null;
  disabled: boolean;
  lang: Lang;
  locale: DateLocale;
  onChoose: (conversationId: string) => void;
}) {
  if (conversations.length < 2) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      {conversations.map((c) => (
        <Button
          key={c.conversation_id}
          size="sm"
          variant={c.conversation_id === selected ? "primary" : "secondary"}
          disabled={disabled}
          onClick={() => onChoose(c.conversation_id)}
        >
          {c.supplier_name ? `${fmt(t(lang, "mail.thread.supplier"), { supplier: c.supplier_name })} · ` : ""}
          {formatDate(c.last_message_at.slice(0, 10), locale)} · {c.message_count}
        </Button>
      ))}
    </div>
  );
}

/** Undo while the last message can still be stopped; Send and Discard for the text on screen. `sent`: the text on screen
 *  is that last message (after a switch it is another thread's text, which can be sent beside Undo). */
function ComposerActions({
  lang,
  undoable,
  sent,
  canSend,
  written,
  onUndo,
  onSend,
  onDiscard,
}: {
  lang: Lang;
  undoable: boolean;
  sent: boolean;
  canSend: boolean;
  written: boolean;
  onUndo: () => void;
  onSend: () => void;
  onDiscard: () => void;
}) {
  return (
    <>
      {undoable && (
        <Button size="sm" variant="danger" onClick={onUndo}>
          {t(lang, "messages.undo")}
        </Button>
      )}
      {!sent && (
        <Button size="sm" variant="primary" disabled={!canSend} onClick={onSend}>
          {t(lang, "messages.send")}
        </Button>
      )}
      {!sent && written && (
        <Button size="sm" variant="ghost" onClick={onDiscard}>
          {t(lang, "messages.discard")}
        </Button>
      )}
    </>
  );
}

/** The thread the composer writes in first: the one it was opened for, or the trip's latest (none: a new one). */
function firstConversation(target: ThreadTarget): string | null {
  return "conversationId" in target ? target.conversationId : (target.conversations[0]?.conversation_id ?? null);
}

/** What the composer holds when it opens: the thread's own saved draft, else the reply's subject and no text. */
function openingDraft(opened: Thread | undefined) {
  const draft = opened?.messages.find((m) => m.status === "draft_autosaved");
  if (draft) return { draftId: draft.message_id, subject: draft.subject ?? "", body: draft.text ?? "" };
  return { draftId: newDraftId(), subject: replySubject(opened?.messages ?? []), body: "" };
}

/** The thread's other unsent draft, while the composer is free for it: not with a message in its Undo time in it. */
function draftBeside(thread: Thread | null, draftId: string, undoable: string | undefined): MailMessage | undefined {
  if (undoable === draftId) return undefined;
  return thread?.messages.find((m) => m.status === "draft_autosaved" && m.message_id !== draftId);
}

type Notice = { ok: boolean; text: string; connect?: boolean };

/** Why the API refused, in words; `connect`: what helps is connecting a mailbox. */
const refusal = (lang: Lang, detail: string): Notice => ({
  ok: false,
  text: t(lang, mailErrorKey(detail) as MessageKey),
  connect: detail === "mailbox_not_connected",
});

/** One composer: the thread on screen, its draft and autosave, Send with Undo. `pane`: the Inbox has read the thread. */
function useMailThread(target: ThreadTarget, lang: Lang, pane?: PaneThread) {
  const router = useRouter();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [selected, setSelected] = useState<string | null>(() => firstConversation(target));
  const [thread, setThread] = useState<Thread | null>(pane?.opened ?? null);
  const [opening] = useState(() => openingDraft(pane?.opened));
  const [draftId, setDraftId] = useState<string>(opening.draftId);
  const [subject, setSubject] = useState(opening.subject);
  const [body, setBody] = useState(opening.body);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [undo, setUndo] = useState<{ messageId: string; until: number } | null>(null);
  const [sending, setSending] = useState(false); // no switch meanwhile: a refused message keeps its text on screen
  // The latest draft fields for the autosave timer and the undo timer: written after each commit (react-hooks/refs:
  // never during render), read only by timers and event handlers.
  const latest = useRef({ subject, body, draftId, selected, undo, onLeft: pane?.onLeft });
  useLayoutEffect(() => {
    latest.current = { subject, body, draftId, selected, undo, onLeft: pane?.onLeft };
  });
  const readByPane = pane !== undefined;
  /** In the pane a reply starts with the subject of the thread; elsewhere the composer starts empty. */
  const emptySubject = () => (readByPane ? replySubject(thread?.messages ?? []) : "");

  const fetchThread = (conversationId: string) => bffSend<Thread>("GET", `conversations/${conversationId}/messages`);

  function applyThread(res: Awaited<ReturnType<typeof fetchThread>>) {
    if (!res.ok) {
      setNotice(refusal(lang, res.detail));
      return;
    }
    setThread(res.data);
    const draft = res.data.messages.find((m) => m.status === "draft_autosaved");
    // What is being written stays; the draft is offered beside it.
    if (draft && !latest.current.body) {
      setDraftId(draft.message_id);
      setSubject(draft.subject ?? "");
      setBody(draft.text ?? "");
    }
  }

  async function load(conversationId: string) {
    const res = await fetchThread(conversationId);
    if (latest.current.selected === conversationId) applyThread(res);
  }

  // The selected conversation's thread; the answer of a conversation no longer selected is dropped.
  useEffect(() => {
    if (!selected || readByPane) return;
    let live = true;
    void fetchThread(selected).then((res) => {
      if (live) applyThread(res);
    });
    return () => {
      live = false;
    };
  }, [selected, readByPane]);

  const address = () => {
    const now = latest.current;
    return now.selected ? { conversation_id: now.selected } : { trip_id: "tripId" in target ? target.tripId : null };
  };

  /** The draft autosave; null once the composer has left the screen. */
  const autosave = useRef<ReturnType<typeof createAutosave> | null>(null);

  /** A message still in its Undo time when the thread is left: the Inbox keeps its Undo on screen. */
  function handOver() {
    const { undo: waiting, selected: conversationId, onLeft } = latest.current;
    if (waiting && conversationId) onLeft?.({ conversationId, messageId: waiting.messageId, state: "sending", until: waiting.until });
  }

  /** The answer to Send came after the thread was left: the Inbox says what became of the message. */
  function answeredLate(ok: boolean) {
    const { selected: conversationId, onLeft } = latest.current;
    if (autosave.current || !conversationId) return;
    const message = { conversationId, messageId: draftId };
    onLeft?.(ok ? { ...message, state: "sending", until: Date.now() + UNDO_MS } : { ...message, state: "refused" });
  }

  /** How often each draft was written (saved, sent, discarded): only the newest write says what became of it. */
  const writes = useRef(new Map<string, number>());
  const wrote = (id: string) => {
    const nth = (writes.current.get(id) ?? 0) + 1;
    writes.current.set(id, nth);
    return nth;
  };
  /** The last save of the draft on screen failed: it is tried again before the draft is left. */
  const unsaved = useRef(false);

  /** On screen the notice says it; once the thread is left the Inbox does. */
  function sayLost(messageId: string) {
    const { selected: conversationId, onLeft } = latest.current;
    if (!autosave.current && conversationId) onLeft?.({ conversationId, messageId, state: "notSaved" });
  }

  /** Saves a draft of the selected thread, which waits for it before it is read again. `queued`: the API has the message
   *  on its way already. */
  async function saveDraft({ id, ...words }: { id: string; subject: string; body: string }): Promise<"saved" | "queued" | "lost"> {
    const conversationId = latest.current.selected;
    const nth = wrote(id);
    const put = bffSend("PUT", `messages/drafts/${id}`, { ...address(), ...words });
    savingDraft(conversationId, put);
    const res = await put;
    const newest = writes.current.get(id) === nth;
    const onScreen = latest.current.draftId === id; // not one left behind
    if (onScreen) setSaveState(res.ok ? "saved" : "idle");
    if (onScreen && newest) unsaved.current = !res.ok;
    if (res.ok) return "saved";
    setNotice(refusal(lang, res.detail));
    if (res.detail === "not_a_draft") return "queued";
    if (newest) sayLost(id);
    return "lost";
  }

  /** Before the draft is left: what is not saved yet is saved now (it reads the fields before anything changes). */
  function saveBeforeLeaving() {
    if (autosave.current?.pending || unsaved.current) void autosave.current?.flush();
    unsaved.current = false;
  }

  // The draft autosave (debounced PUT), created after mount so its callback, which reads `latest`, is never part of a
  // render (react-hooks/refs); the handlers reach it through the ref.
  useEffect(() => {
    const saver = createAutosave(async () => {
      const now = latest.current;
      if (!now.subject && !now.body) return;
      setSaveState("saving");
      await saveDraft({ id: now.draftId, subject: now.subject, body: now.body });
    });
    autosave.current = saver;
    return () => {
      saveBeforeLeaving(); // leaving the page keeps the last words
      autosave.current = null;
      handOver();
    };
  }, []);

  function emptyComposer() {
    setThread((old) => old && { ...old, messages: old.messages.filter((m) => m.message_id !== draftId || m.status !== "draft_autosaved") });
    setDraftId(newDraftId());
    setSubject(emptySubject());
    setBody("");
    setSaveState("idle");
  }

  /** Another thread is another person: what is written stays with the thread it was written in, saved as its draft, and
   *  the composer starts empty (the new thread's own draft comes with its messages). */
  function choose(conversationId: string) {
    if (conversationId === selected) return;
    saveBeforeLeaving();
    emptyComposer();
    setThread(null);
    if (!undo) setNotice(null);
    setSelected(conversationId);
  }

  useEffect(() => {
    if (!undo) return;
    const left = undo.until - Date.now();
    const timer = setTimeout(() => {
      setUndo(null);
      // After a switch the composer holds another thread's text: it stays.
      if (latest.current.draftId === undo.messageId) emptyComposer();
      if (latest.current.selected) void load(latest.current.selected);
      router.refresh();
    }, Math.max(0, left));
    return () => clearTimeout(timer);
  }, [undo]);

  /** The conversation's other unsent draft comes into the composer, and what is written now takes its place. */
  function switchDraft(other: MailMessage) {
    saveBeforeLeaving();
    const now: MailMessage = { ...other, message_id: draftId, subject, text: body };
    setThread((old) => old && { ...old, messages: [...old.messages.filter((m) => m.message_id !== draftId), ...(written ? [now] : [])] });
    setDraftId(other.message_id);
    setSubject(other.subject ?? "");
    setBody(other.text ?? "");
    setSaveState("idle");
  }

  function send() {
    const sent = sendWritten();
    savingDraft(selected, sent); // left now, the thread is read again only when it is known what became of the message
    return sent;
  }

  /** The words go or are given up: no earlier save has anything to say about them any more. */
  function endDraft() {
    autosave.current?.cancel();
    wrote(draftId);
    unsaved.current = false;
  }

  async function sendWritten() {
    endDraft();
    setNotice(null);
    setSending(true);
    pane?.onSending();
    const res = await bffSend<{ conversation_id: string }>("POST", "messages", {
      message_id: draftId,
      ...address(),
      subject,
      body,
    });
    setSending(false);
    if (!res.ok) {
      // What was refused stays a draft of its own thread: saved now when that thread was left while the message was on its
      // way, else by the autosave Send had cancelled, so leaving the thread later still keeps it.
      const here = !!autosave.current && latest.current.draftId === draftId;
      if (here) autosave.current?.schedule();
      const draft = here ? "saved" : await saveDraft({ id: draftId, subject, body });
      setNotice(refusal(lang, res.detail));
      if (draft !== "lost") answeredLate(draft === "queued"); // else the save has said so
      return;
    }
    answeredLate(true);
    if (!selected) setSelected(res.data.conversation_id);
    setNotice({ ok: true, text: tr("messages.queued") });
    setUndo({ messageId: draftId, until: Date.now() + UNDO_MS });
  }

  async function undoSend() {
    if (!undo) return;
    const res = await bffSend("POST", `messages/${undo.messageId}/undo`);
    setUndo(null);
    setNotice(res.ok ? { ok: true, text: tr("messages.undone") } : refusal(lang, res.detail));
  }

  async function discard() {
    endDraft();
    emptyComposer(); // before the call: a switch while it runs must not empty the next thread's text
    await bffSend("DELETE", `messages/drafts/${draftId}`);
  }

  async function edit(m: MailMessage) {
    const res = await bffSend("POST", `messages/${m.message_id}/edit`);
    if (latest.current.selected !== selected) return; // another thread is open: the draft waits in its own
    if (!res.ok) {
      setNotice(refusal(lang, res.detail));
      return;
    }
    setDraftId(m.message_id);
    setSubject(m.subject ?? "");
    setBody(m.text ?? "");
    if (selected) void load(selected);
  }

  const write = (field: "subject" | "body", value: string) => {
    (field === "subject" ? setSubject : setBody)(value);
    autosave.current?.schedule();
  };
  const visible = (thread?.messages ?? []).filter((m) => m.status !== "draft_autosaved");
  const written = !!body || subject !== emptySubject();
  const otherDraft = sending ? undefined : draftBeside(thread, draftId, undo?.messageId);
  return { otherDraft, switchDraft, selected, visible, draftId, subject, body, written, saveState, notice, undo, sending, write, choose, send, undoSend, discard, edit };
}

type MailThreadState = ReturnType<typeof useMailThread>;

function MailComposer({ mail, savedReplies, lang, pane }: { mail: MailThreadState; savedReplies: SavedReply[]; lang: Lang; pane: boolean }) {
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  const { subject, body, saveState, undo, sending, write } = mail;
  return (
    <div style={{ display: "grid", gap: 8 }} data-testid="messages-composer">
      {!pane && <strong style={{ fontSize: 13 }}>{tr("messages.compose")}</strong>}
      {mail.otherDraft && (
        <div role="status" data-testid="messages-other-draft" style={{ display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center", fontSize: TYPE.caption, color: K.muted }}>
          <span>{tr("messages.otherDraft")}</span>
          <Button size="sm" onClick={() => mail.switchDraft(mail.otherDraft!)}>{tr("messages.otherDraft.open")}</Button>
        </div>
      )}
      {savedReplies.length > 0 && (
        <select
          aria-label={tr("messages.savedReply")}
          style={field}
          value=""
          onChange={(e) => {
            const reply = savedReplies.find((r) => r.saved_reply_id === e.target.value);
            if (reply) write("body", body ? `${body}\n\n${reply.body}` : reply.body);
          }}
        >
          <option value="">{tr("messages.savedReply")}</option>
          {savedReplies.map((r) => (
            <option key={r.saved_reply_id} value={r.saved_reply_id}>
              {r.title}
            </option>
          ))}
        </select>
      )}
      <input
        aria-label={tr("messages.subject")}
        placeholder={tr("messages.subject")}
        style={field}
        value={subject}
        maxLength={MAX_SUBJECT}
        onChange={(e) => write("subject", e.target.value)}
      />
      <textarea
        aria-label={tr("messages.body")}
        placeholder={tr("messages.body")}
        style={{ ...field, minHeight: pane ? 84 : 120, resize: "vertical" }}
        value={body}
        onChange={(e) => write("body", e.target.value)}
      />
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <ComposerActions
          lang={lang}
          undoable={!!undo}
          sent={undo?.messageId === mail.draftId}
          canSend={hydrated && !sending && !!body.trim()}
          written={mail.written}
          onUndo={mail.undoSend}
          onSend={mail.send}
          onDiscard={mail.discard}
        />
        <span style={{ fontSize: 12, color: K.muted }} data-testid="messages-save-state">
          {saveState === "saving" ? tr("messages.saving") : saveState === "saved" ? tr("messages.saved") : ""}
        </span>
      </div>
    </div>
  );
}

type MailThreadProps = {
  target: ThreadTarget;
  savedReplies: SavedReply[];
  lang: Lang;
  locale: DateLocale;
  /** The trip is cancelled or being cancelled: the composer stays, with a note that says so. */
  closed?: boolean;
  pane?: PaneThread;
};

function MailNotice({ notice, lang }: { notice: Notice | null; lang: Lang }) {
  if (!notice) return null;
  return (
    <p role="status" style={{ margin: 0, fontSize: 13, color: notice.ok ? K.ink : K.danger }} data-testid="messages-notice">
      {notice.text}{" "}
      {notice.connect && (
        <KitLink look="inline" href="/settings/mailbox" data-testid="messages-connect-mailbox">
          {t(lang, "inbox.connectMailbox")}
        </KitLink>
      )}
    </p>
  );
}

function MailThreadView({ target, savedReplies, lang, locale, closed = false, pane }: MailThreadProps) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const mail = useMailThread(target, lang, pane);
  const { visible } = mail;
  const notice = <MailNotice notice={mail.notice} lang={lang} />;
  return (
    <div style={threadColumn(!!pane)}>
      {closed && (
        <p data-testid="messages-closed" style={{ margin: 0, padding: "8px 10px", borderRadius: 8, background: K.bg, fontSize: 12.5, color: K.muted }}>
          {tr("messages.closed")}
        </p>
      )}
      <ThreadPicker conversations={"tripId" in target ? target.conversations : []} selected={mail.selected} disabled={mail.sending} lang={lang} locale={locale} onChoose={mail.choose} />
      {!pane && notice}
      <ThreadScroll pane={!!pane} label={tr("messages.title")} count={visible.length}>
        {visible.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{tr("messages.empty")}</p>
        ) : (
          <ul style={{ margin: 0, padding: 0, display: "grid", gap: 8 }}>
            {visible.map((m) => (
              <MessageItem key={m.message_id} m={m} lang={lang} locale={locale} onEdit={pane?.instead ? undefined : mail.edit} />
            ))}
          </ul>
        )}
      </ThreadScroll>
      {pane && notice}
      {pane?.instead ?? <MailComposer mail={mail} savedReplies={savedReplies} lang={lang} pane={!!pane} />}
    </div>
  );
}

/** An e-mail thread with its composer, for the trip page (its threads, the picker) or for one conversation (AA-1333).
 *  Each target has its own composer: another conversation is another person, so no text, draft id or answer of the one
 *  left behind reaches it. What was typed there is saved in its own thread on the way out. */
export function MailThread(props: MailThreadProps) {
  const { target } = props;
  return <MailThreadView key={"tripId" in target ? target.tripId : target.conversationId} {...props} />;
}

export function MessagesPanel({
  tripId,
  conversations,
  savedReplies,
  lang,
  locale,
  closed: closedProp = false,
}: {
  tripId: string;
  conversations: Conversation[];
  savedReplies: SavedReply[];
  lang: Lang;
  locale: DateLocale;
  /** AA-957 S262 round 3 (C12 §2.7): the trip is cancelled or being cancelled. The composer stays (the agency still
   * owes the client the refund and the wrap-up; §2.7 stops the automated messages, not the agency's own), with a note
   * that says so. */
  closed?: boolean;
}) {
  const closed = useTripClosed(closedProp);
  return (
    <Panel title={t(lang, "messages.title")} testId="trip-messages">
      <MailThread target={{ tripId, conversations }} savedReplies={savedReplies} lang={lang} locale={locale} closed={closed} />
    </Panel>
  );
}
