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

export type LeftItem = { message: LeftMessage; name: string };

interface Handlers {
  lang: Lang;
  /** The message went: nothing to undo any more. */
  onGone: (messageId: string) => void;
  onDismiss: (messageId: string) => void;
  onUndone: (conversationId: string) => void;
  onOpen: (conversationId: string) => void;
}

function Item({ item, lang, onGone, onDismiss, onUndone, onOpen }: { item: LeftItem } & Handlers) {
  const { message, name } = item;
  const { messageId, conversationId } = message;
  const until = message.state === "sending" ? message.until : null;
  const [state, setState] = useState<"sending" | "undoing" | "undone" | "refused">(message.state);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (state !== "sending" || until === null) return;
    const timer = setTimeout(() => onGone(messageId), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [state, until, messageId, onGone]);

  async function undo() {
    setState("undoing");
    const res = await bffSend("POST", `messages/${messageId}/undo`);
    if (!res.ok) {
      setError(t(lang, mailErrorKey(res.detail) as MessageKey));
      return;
    }
    if (message.state === "sending" && message.text) restoreTextDraft(conversationId, message.text);
    setState("undone");
    onUndone(conversationId);
  }

  const words = state === "undoing" ? "sending" : state;
  return (
    <li
      data-testid={`inbox-left-${messageId}`}
      style={{ listStyle: "none", display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center", fontSize: TYPE.small, padding: `${SPACE.sm} ${SPACE.md}`, borderRadius: RADIUS.md, border: `1px solid ${K.line2}`, background: K.card, color: K.ink }}
    >
      <span style={{ flex: "1 1 200px", minWidth: 0, overflowWrap: "anywhere", color: error ? K.danger : K.ink }}>
        {error ?? fmt(t(lang, `inbox.left.${words}`), { name })}
      </span>
      {state === "sending" ? (
        <Button size="sm" variant="danger" onClick={() => void undo()} testId={`inbox-left-${messageId}-undo`}>
          {t(lang, "messages.undo")}
        </Button>
      ) : (
        (state !== "undoing" || error) && (
          <>
            <Button size="sm" onClick={() => onOpen(conversationId)}>{t(lang, "inbox.left.open")}</Button>
            <Button size="sm" variant="ghost" onClick={() => onDismiss(messageId)}>{t(lang, "inbox.left.dismiss")}</Button>
          </>
        )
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
            <Item key={item.message.messageId} item={item} {...handlers} />
          ))}
        </ul>
      )}
    </div>
  );
}
