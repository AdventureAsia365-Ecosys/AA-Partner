"use client";
// web/components/messaging/TextMessagesPanel.tsx — the trip's WhatsApp and SMS (AA-958, card CRM-28; WF-11 "WhatsApp
// window open 21 h left (outside: templates)"). One tab per channel: the thread with the client (their messages and the
// agency's, each outbound one with its delivery state from the status callbacks), the WhatsApp window, and the
// composer: free text while the window is open (SMS always), otherwise an approved template with its values and a
// preview. Send queues the message with the 10-second Undo of the mail composer (POST messages/{id}/undo). Why a
// channel cannot send (not connected, no mobile number, the client texted STOP) is said in words. Marketing templates
// are offered only to a client who agreed to marketing messages. TextThread (AA-1333) is the same thread and composer for
// a trip or for one conversation; TextMessagesPanel is its trip card.
// `pane` is that thread inside the Inbox: already read, scrolling over a composer that stays in view. An unsent text of
// one conversation stays in this tab's memory (lib/textDrafts.ts).
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Badge, Button, Field, Input, K, LoadError, Select, Tabs, Textarea, useHydrated } from "@/app/_kit";
import { ThreadScroll, threadColumn } from "@/components/inbox/ThreadScroll";
import { useTripClosed } from "@/components/pipeline/TripClosed";
import { Panel } from "@/components/PageTitle";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import type { PaneThread } from "@/lib/inbox";
import { newDraftId, UNDO_MS, type Conversation, type MailMessage, type Thread } from "@/lib/mail";
import {
  deliveryTone,
  failureKey,
  MAX_TEXT,
  messagingErrorKey,
  renderTemplate,
  sendableTemplates,
  TEXT_CHANNELS,
  templateVariables,
  variableOk,
  windowHoursLeft,
  type ChannelTemplate,
  type ComposeState,
  type Delivery,
  type TextChannel,
} from "@/lib/messaging";
import { savingDraft } from "@/lib/draftSaves";
import { answeredTextDraft, keepTextDraft, readTextDraft, sendingTextDraft, sentTextDraft, type TextDraft } from "@/lib/textDrafts";

/** The end of the Undo delay, and the time left to it (outside render: the clock is read in handlers / effects). */
const undoUntil = () => Date.now() + UNDO_MS;
const msUntil = (until: number) => Math.max(0, until - Date.now());

type TextMessage = MailMessage & { delivery?: Delivery | null };
type TextThread = Thread & { messages: TextMessage[]; window_until?: string | null; opted_out_at?: string | null };

function Bubble({ m, lang, locale }: { m: TextMessage; lang: Lang; locale: DateLocale }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const out = m.direction === "out";
  const failed = m.status === "failed" || m.status === "held_reconnect";
  return (
    <li
      data-testid={`text-${m.message_id}`}
      style={{
        listStyle: "none",
        justifySelf: out ? "end" : "start",
        maxWidth: "min(520px, 92%)",
        padding: "8px 10px",
        borderRadius: 10,
        border: `1px solid ${K.line2}`,
        background: out ? K.card : K.bg,
        display: "grid",
        gap: 4,
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 11.5, color: K.muted, alignItems: "center" }}>
        <span>{out ? tr("msg.from") + " " + (m.from ?? "") : (m.from ?? tr("msg.unknownNumber"))}</span>
        <span>{formatDate(m.occurred_at.slice(0, 10), locale)}</span>
        {out && !failed && m.delivery?.status && (
          <Badge tone={deliveryTone(m.delivery.status)}>{tr(`msg.delivery.${m.delivery.status}`)}</Badge>
        )}
        {out && !failed && !m.delivery?.status && <Badge tone="neutral">{tr(`messages.status.${m.status}`)}</Badge>}
      </div>
      <div style={{ whiteSpace: "pre-wrap", fontSize: 13, overflowWrap: "anywhere" }}>{m.text}</div>
      {m.attachment_notes.includes("media_not_kept") && (
        <span style={{ fontSize: 12, color: K.muted }}>{tr("msg.mediaNotKept")}</span>
      )}
      {failed && (
        <span data-testid={`text-${m.message_id}-failure`} style={{ fontSize: 12, color: K.danger }}>
          {tr(failureKey(m.failure_code))}
        </span>
      )}
    </li>
  );
}

/** What the texts panel writes to (AA-1333): one conversation on its channel, or a trip's client on either channel. */
export type TextTarget = { conversationId: string; channel: TextChannel } | { tripId: string; conversations: Conversation[] };

function firstChannel(target: TextTarget): TextChannel {
  if ("conversationId" in target) return target.channel;
  return (target.conversations.find((c) => c.channel === "whatsapp" || c.channel === "sms")?.channel as TextChannel) ?? "whatsapp";
}

/** The conversation shown for a channel: the target's own, or the trip's latest on it. */
function conversationOn(target: TextTarget, channel: TextChannel): string | undefined {
  if ("conversationId" in target) return target.conversationId;
  return target.conversations
    .filter((c) => c.channel === channel)
    .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at))[0]?.conversation_id;
}

function writeTo(target: TextTarget, channel: TextChannel, conversationId: string | undefined) {
  if (conversationId) return { conversation_id: conversationId };
  return "tripId" in target ? { trip_id: target.tripId, channel } : {};
}

const emptyDraft = (): TextDraft => ({ draftId: newDraftId(), body: "", templateSid: "", values: {} });

/** What is written to one conversation outlives the composer: kept while it is unsent, and handed to the Inbox when the
 *  thread is left with the message on its way (`undo`), or before the answer to Send came (`answeredLate`). */
function useKeptText(kept: string | null, draft: TextDraft, undo: { messageId: string; until: number } | null, pane?: PaneThread) {
  const latest = useRef({ draft, undo, onLeft: pane?.onLeft });
  const onScreen = useRef(false);
  useLayoutEffect(() => {
    latest.current = { draft, undo, onLeft: pane?.onLeft };
    if (kept) keepTextDraft(kept, undo ? null : draft);
  });
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
      const { draft: text, undo: waiting, onLeft } = latest.current;
      if (kept && waiting) onLeft?.({ conversationId: kept, messageId: waiting.messageId, state: "sending", until: waiting.until, text });
    };
  }, [kept]);
  return function answeredLate(ok: boolean, text: TextDraft) {
    if (onScreen.current || !kept) return;
    if (ok) sentTextDraft(kept, text);
    const message = { conversationId: kept, messageId: text.draftId };
    latest.current.onLeft?.(ok ? { ...message, state: "sending", until: undoUntil(), text } : { ...message, state: "refused" });
  };
}

/** One text composer: the thread on screen, what may be sent, the text or the template, Send with Undo. `pane`: the
 *  Inbox has read the thread. */
function useTextThread(target: TextTarget, lang: Lang, pane?: PaneThread) {
  const router = useRouter();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [channel, setChannel] = useState<TextChannel>(() => firstChannel(target));
  const [state, setState] = useState<ComposeState | null>(null);
  const [stateFailed, setStateFailed] = useState(false);
  const [thread, setThread] = useState<TextThread | null>((pane?.opened as TextThread | undefined) ?? null);
  const kept = "conversationId" in target ? target.conversationId : null;
  const [opening] = useState(() => readTextDraft(kept) ?? emptyDraft());
  const [body, setBody] = useState(opening.body);
  const [templateSid, setTemplateSid] = useState(opening.templateSid);
  const [values, setValues] = useState(opening.values);
  const [draftId, setDraftId] = useState(opening.draftId);
  const [undo, setUndo] = useState<{ messageId: string; until: number } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  const conversationId = conversationOn(target, channel);
  const about = "tripId" in target ? `trip_id=${target.tripId}` : `conversation_id=${target.conversationId}`;
  const [stateTick, setStateTick] = useState(0);
  const [threadTick, setThreadTick] = useState(0);
  const readByPane = pane !== undefined;
  const readOnly = !!pane?.instead;
  const answeredLate = useKeptText(kept, { draftId, body, templateSid, values }, undo, pane);

  useEffect(() => {
    if (readOnly) return;
    let stopped = false;
    void (async () => {
      const res = await bffSend<ComposeState>("GET", `messaging/compose?${about}`);
      if (stopped) return;
      setStateFailed(!res.ok);
      if (res.ok) setState(res.data);
    })();
    return () => {
      stopped = true;
    };
  }, [about, stateTick, readOnly]);

  useEffect(() => {
    if (!conversationId || (readByPane && threadTick === 0)) return;
    let stopped = false;
    void (async () => {
      const res = await bffSend<TextThread>("GET", `conversations/${conversationId}/messages`);
      if (stopped) return;
      if (res.ok) setThread(res.data);
      else setNotice({ ok: false, text: t(lang, messagingErrorKey(res.detail) as MessageKey) });
    })();
    return () => {
      stopped = true;
    };
  }, [conversationId, threadTick, lang, readByPane]);

  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => {
      setUndo(null);
      setDraftId(newDraftId());
      setBody("");
      setTemplateSid("");
      setValues({});
      setThreadTick((n) => n + 1);
      setStateTick((n) => n + 1);
      router.refresh();
    }, msUntil(undo.until));
    return () => clearTimeout(timer);
  }, [undo, router]);

  const chooseChannel = (k: TextChannel) => {
    setChannel(k);
    setTemplateSid("");
    setValues({});
  };
  const setValue = (name: string, value: string) => setValues((old) => ({ ...old, [name]: value }));

  /** ``names``: the values of the chosen template, or null for free text. */
  function send(names: string[] | null) {
    if (inFlight.current) return; // pressed twice: the second answer would be about a message that has gone
    inFlight.current = true;
    setSending(true);
    const written = { draftId, body, templateSid, values };
    if (kept) sendingTextDraft(kept, written);
    const sent = sendWritten(names, written).finally(() => {
      inFlight.current = false;
      setSending(false);
    });
    savingDraft(kept, sent); // left now, the thread is read again only when it is known what became of the text
  }

  async function sendWritten(names: string[] | null, written: TextDraft) {
    setNotice(null);
    pane?.onSending();
    const payload = names
      ? { content_sid: templateSid, variables: Object.fromEntries(names.map((n) => [n, (values[n] ?? "").trim()])) }
      : { body };
    const res = await bffSend<{ message_id: string; conversation_id: string }>("POST", "messaging/messages", {
      message_id: draftId,
      ...writeTo(target, channel, conversationId),
      ...payload,
    });
    if (kept) answeredTextDraft(kept, written, res.ok);
    if (!res.ok) {
      setNotice({ ok: false, text: tr(messagingErrorKey(res.detail)) });
      answeredLate(false, written);
      return;
    }
    answeredLate(true, written);
    setNotice({ ok: true, text: tr("msg.queued") });
    setUndo({ messageId: draftId, until: undoUntil() });
    if (!conversationId) router.refresh();
  }

  async function undoSend() {
    if (!undo) return;
    const res = await bffSend("POST", `messages/${undo.messageId}/undo`);
    setUndo(null);
    setNotice(res.ok ? { ok: true, text: tr("msg.undone") } : { ok: false, text: tr(messagingErrorKey(res.detail)) });
  }

  const shown = conversationId && thread?.conversation_id === conversationId ? thread : null;
  return {
    channel, chooseChannel, state, stateFailed, readState: () => setStateTick((n) => n + 1), shown, body, setBody, templateSid, setTemplateSid, values, setValue, undo, notice, sending, send, undoSend,
  }; // prettier-ignore
}

type TextThreadState = ReturnType<typeof useTextThread>;

/** Hours left in the WhatsApp window (0: closed, or a text message). */
function hoursLeft({ channel, state, shown }: TextThreadState): number {
  return channel === "whatsapp" ? windowHoursLeft(shown?.window_until ?? state?.channels[channel].window_until) : 0;
}

/** The WhatsApp window left, and the templates this client may get. */
function templateChoice(text: TextThreadState) {
  const { channel, state, templateSid } = text;
  const hours = hoursLeft(text);
  const needsTemplate = channel === "whatsapp" && hours === 0;
  // Marketing templates need the client's marketing yes (the API refuses them too, and the dispatcher checks again).
  const all = state?.templates ?? [];
  const templates = sendableTemplates(all);
  const template = templates.find((x) => x.content_sid === templateSid);
  return {
    hours,
    needsTemplate,
    useTemplate: needsTemplate || templateSid !== "",
    templates,
    hiddenMarketing: all.length > templates.length,
    template,
    names: template ? templateVariables(template) : [],
  };
}

type TemplateChoice = ReturnType<typeof templateChoice>;

/** Whether what is written can go: a template with every value, or a text within the channel's length. */
function isReady({ values, body, channel }: TextThreadState, { useTemplate, template, names }: TemplateChoice): boolean {
  if (useTemplate) return !!template && names.every((n) => variableOk(values[n] ?? ""));
  return body.trim().length > 0 && body.length <= MAX_TEXT[channel];
}

/** WhatsApp only: the window, and the approved templates to pick from. */
function WhatsAppChoice({ text, choice, lang }: { text: TextThreadState; choice: TemplateChoice; lang: Lang }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const { hours, needsTemplate, templates, hiddenMarketing } = choice;
  return (
    <>
      <span data-testid="texts-window" style={{ fontSize: 12.5, color: hours > 0 ? K.ink : K.muted }}>
        {hours > 0 ? fmt(tr("msg.window"), { hours }) : tr("msg.windowClosed")}
      </span>
      {templates.length > 0 && (
        <Field label={tr("msg.template")}>
          <Select
            value={text.templateSid}
            onChange={(e) => text.setTemplateSid(e.currentTarget.value)}
            placeholder={needsTemplate ? tr("msg.templatePick") : tr("msg.templateNone")}
            options={templates.map((x) => ({ value: x.content_sid, label: `${x.name} (${x.language})` }))}
            data-testid="texts-template"
          />
        </Field>
      )}
      {hiddenMarketing && (
        <span data-testid="texts-marketing-hidden" style={{ fontSize: 12.5, color: K.muted }}>
          {tr("msg.marketingHidden")}
        </span>
      )}
    </>
  );
}

function TemplateFields({ text, template, names, lang }: { text: TextThreadState; template: ChannelTemplate; names: string[]; lang: Lang }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const { values, setValue } = text;
  return (
    <>
      {names.map((n) => (
        <Field key={n} label={fmt(tr("msg.variable"), { name: n })}>
          <Input
            value={values[n] ?? ""}
            maxLength={1024}
            onChange={(e) => setValue(n, e.currentTarget.value)}
          />
        </Field>
      ))}
      <Field label={tr("msg.preview")}>
        <div data-testid="texts-preview" style={{ whiteSpace: "pre-wrap", fontSize: 13, color: K.ink, overflowWrap: "anywhere" }}>
          {renderTemplate(template.body, values)}
        </div>
      </Field>
    </>
  );
}

function TextBody({ text, lang, rows }: { text: TextThreadState; lang: Lang; rows: number }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const { body, setBody, channel } = text;
  return (
    <Field label={tr("msg.text")} hint={fmt(tr("msg.chars"), { n: body.length, max: MAX_TEXT[channel] })}>
      <Textarea
        rows={rows}
        value={body}
        maxLength={MAX_TEXT[channel]}
        onChange={(e) => setBody(e.currentTarget.value)}
        data-testid="texts-body"
      />
    </Field>
  );
}

function TextComposer({ text, lang, pane }: { text: TextThreadState; lang: Lang; pane: boolean }) {
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  const choice = templateChoice(text);
  const { useTemplate, template, names } = choice;
  return (
    <div style={{ display: "grid", gap: 8 }} data-testid="texts-composer">
      {text.channel === "whatsapp" && <WhatsAppChoice text={text} choice={choice} lang={lang} />}
      {useTemplate && template && <TemplateFields text={text} template={template} names={names} lang={lang} />}
      {!useTemplate && <TextBody text={text} lang={lang} rows={pane ? 3 : 4} />}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {text.undo ? (
          <Button size="sm" variant="danger" onClick={text.undoSend} testId="texts-undo">
            {tr("msg.undo")}
          </Button>
        ) : (
          <Button size="sm" variant="primary" disabled={!hydrated || text.sending || !isReady(text, choice)} onClick={() => text.send(useTemplate ? names : null)} testId="texts-send">
            {tr("msg.send")}
          </Button>
        )}
      </div>
    </div>
  );
}

function Bubbles({ text, lang, locale }: { text: TextThreadState; lang: Lang; locale: DateLocale }) {
  const visible = (text.shown?.messages ?? []).filter((m) => m.status !== "draft_autosaved");
  if (visible.length === 0) {
    return (
      <p style={{ margin: 0, fontSize: 13, color: K.muted }} data-testid="texts-empty">
        {t(lang, "msg.panelEmpty")}
      </p>
    );
  }
  return (
    <ul style={{ margin: 0, padding: 0, display: "grid", gap: 6 }} data-testid="texts-thread">
      {visible.map((m) => (
        <Bubble key={m.message_id} m={m} lang={lang} locale={locale} />
      ))}
    </ul>
  );
}

/** The composer, or why this channel cannot send. */
function Reply({ text, lang, pane }: { text: TextThreadState; lang: Lang; pane: boolean }) {
  const here = text.state?.channels[text.channel];
  if (here?.available) return <TextComposer text={text} lang={lang} pane={pane} />;
  if (!text.state && text.stateFailed) return <LoadError what={t(lang, "inbox.what.compose")} onRetry={text.readState} testId="texts-compose-error" />;
  if (!here?.reason) return null;
  return (
    <p data-testid="texts-reason" style={{ margin: 0, fontSize: 13, color: K.muted }}>
      {t(lang, `msg.reason.${here.reason}` as MessageKey)}
    </p>
  );
}

type TextThreadProps = {
  target: TextTarget;
  lang: Lang;
  locale: DateLocale;
  closed?: boolean;
  pane?: PaneThread;
};

function TextThreadView({ target, lang, locale, closed = false, pane }: TextThreadProps) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const text = useTextThread(target, lang, pane);
  const { channel, notice } = text;
  return (
    <div style={threadColumn(!!pane)}>
      {"tripId" in target && (
        <Tabs
          tabs={TEXT_CHANNELS.map((c) => ({ key: c, label: tr(`msg.channel.${c}`) }))}
          active={channel}
          onChange={(k) => text.chooseChannel(k as TextChannel)}
          testId="texts-channel"
        />
      )}
      {closed && (
        <p style={{ margin: 0, padding: "8px 10px", borderRadius: 8, background: K.bg, fontSize: 12.5, color: K.muted }}>
          {tr("messages.closed")}
        </p>
      )}
      <ThreadScroll pane={!!pane} label={tr("messages.title")} count={text.shown?.messages.length ?? 0}>
        <Bubbles text={text} lang={lang} locale={locale} />
      </ThreadScroll>
      {notice && (
        <p role="status" data-testid="texts-notice" style={{ margin: 0, fontSize: 13, color: notice.ok ? K.ink : K.danger }}>
          {notice.text}
        </p>
      )}
      {pane?.instead ?? <Reply text={text} lang={lang} pane={!!pane} />}
    </div>
  );
}

/** A WhatsApp / SMS thread with its composer, for the trip page (both channels) or for one conversation (AA-1333).
 *  Each target has its own composer: another conversation is another person, so no text of the one left behind
 *  reaches it; it is there again when that conversation is opened (lib/textDrafts.ts: texts have no saved drafts). */
export function TextThread(props: TextThreadProps) {
  const { target } = props;
  return <TextThreadView key={"tripId" in target ? target.tripId : target.conversationId} {...props} />;
}

export function TextMessagesPanel({
  tripId,
  conversations,
  lang,
  locale,
  closed: closedProp = false,
}: {
  tripId: string;
  /** The trip's SMS / WhatsApp conversations (GET conversations?trip_id=, channel sms | whatsapp). */
  conversations: Conversation[];
  lang: Lang;
  locale: DateLocale;
  closed?: boolean;
}) {
  const closed = useTripClosed(closedProp);
  return (
    <Panel title={t(lang, "msg.panel")} testId="trip-texts">
      <TextThread target={{ tripId, conversations }} lang={lang} locale={locale} closed={closed} />
    </Panel>
  );
}
