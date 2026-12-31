"use client";
// web/components/inbox/LeftMessages.tsx — AA-1333: messages whose conversation was left before their Undo time ended.
// Each stays on screen with its Undo until it goes; one the API refused after the thread was left says so here. Undo
// puts an e-mail back as the thread's saved draft (the API does) and a text back into its composer (lib/textDrafts.ts).
import { useEffect, useState } from "react";
import { Button, K, RADIUS, SPACE, TYPE } from "@/app/_kit";
import { bffSend } from "@/lib/bffClient";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import type { LeftMessage } from "@/lib/inbox";
import { mailErrorKey } from "@/lib/mail";
import { restoreTextDraft } from "@/lib/textDrafts";

/** `seq` numbers the hand-overs: Undo and a refusal keep the message id, so the same id can be left again. `end`: what
 *  Undo came to: `mixed` when a template and a text met there and one gave way; `error` is the sentence of a refusal. */
export type LeftItem = { seq: number; message: LeftMessage; name: string; end?: { undone: true; mixed: boolean } | { undone: false; error: string } };

/** Its line is about the past (undone, refused, Undo too late): it goes once its conversation is opened or sent from. */
export const isSettled = (item: LeftItem) => item.message.state !== "sending" || item.end !== undefined;

interface Handlers {
  lang: Lang;
  /** The message went: nothing to undo any more. */
  onGone: (messageId: string) => void;
  onDismiss: (messageId: string) => void;
  onUndo: (item: LeftItem, end: NonNullable<LeftItem["end"]>) => void;
  onOpen: (conversationId: string) => void;
}

/** Takes the line away when the message went, and runs its Undo. */
function useUndo(item: LeftItem, { lang, onGone, onUndo }: Pick<Handlers, "lang" | "onGone" | "onUndo">) {
  const { messageId, conversationId } = item.message;
  const until = item.message.state === "sending" ? item.message.until : null;
  const text = item.message.state === "sending" ? item.message.text : undefined;
  const [undoing, setUndoing] = useState(false);
  const [failed, setFailed] = useState(false); // Undo did not get through: it can be pressed again while there is time
  const waiting = !undoing && !isSettled(item);

  useEffect(() => {
    if (!waiting || until === null) return;
    const timer = setTimeout(() => onGone(messageId), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [waiting, until, messageId, onGone]);

  async function undo() {
    setUndoing(true);
    const res = await bffSend("POST", `messages/${messageId}/undo`);
    if (!res.ok && (res.status === 0 || res.status >= 500) && until !== null && Date.now() < until) {
      setFailed(true);
      setUndoing(false);
      return;
    }
    if (!res.ok) {
      onUndo(item, { undone: false, error: t(lang, mailErrorKey(res.detail) as MessageKey) });
      return;
    }
    const whole = !text || restoreTextDraft(conversationId, text);
    onUndo(item, { undone: true, mixed: !whole });
  }
  return { waiting, undo, failed: failed && waiting };
}

/** What the line says, and whether it is about something that went wrong. */
function lineOf({ message, name, end }: LeftItem, failed: boolean, lang: Lang): { text: string; wrong: boolean } {
  if (end && !end.undone) return { text: end.error, wrong: true };
  if (failed) return { text: fmt(t(lang, "inbox.left.undoFailed"), { name }), wrong: true };
  const words = end ? (end.mixed ? "undoneMixed" : "undone") : message.state;
  return { text: fmt(t(lang, `inbox.left.${words}`), { name }), wrong: message.state === "notSaved" };
}

function Item({ item, lang, onGone, onDismiss, onUndo, onOpen }: { item: LeftItem } & Handlers) {
  const { messageId, conversationId } = item.message;
  const { waiting, undo, failed } = useUndo(item, { lang, onGone, onUndo });
  const { text, wrong } = lineOf(item, failed, lang);
  return (
    <li
      data-testid={`inbox-left-${messageId}`}
      style={{ listStyle: "none", display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center", fontSize: TYPE.small, padding: `${SPACE.sm} ${SPACE.md}`, borderRadius: RADIUS.md, border: `1px solid ${K.line2}`, background: K.card, color: K.ink }}
    >
      <span style={{ flex: "1 1 200px", minWidth: 0, overflowWrap: "anywhere", color: wrong ? K.danger : K.ink }}>
        {text}
      </span>
      {waiting && (
        <Button size="sm" variant="danger" onClick={() => void undo()} testId={`inbox-left-${messageId}-undo`}>
          {t(lang, "messages.undo")}
        </Button>
      )}
      {isSettled(item) && (
        <>
          <Button size="sm" onClick={() => onOpen(conversationId)}>{t(lang, "inbox.left.open")}</Button>
          <Button size="sm" variant="ghost" onClick={() => onDismiss(messageId)}>{t(lang, "inbox.left.dismiss")}</Button>
        </>
      )}
    </li>
  );
}

/** Always there, so a screen reader hears a message that is added. */
export function LeftMessages({ items, ...handlers }: { items: LeftItem[] } & Handlers) {
  return (
    <div role="status">
      {items.length > 0 && (
        <ul aria-label={t(handlers.lang, "inbox.left")} style={{ margin: 0, padding: 0, display: "grid", gap: SPACE.sm, marginBottom: SPACE.md }}>
          {items.map((item) => (
            <Item key={item.seq} item={item} {...handlers} />
          ))}
        </ul>
      )}
    </div>
  );
}
