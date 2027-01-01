"use client";
// web/components/inbox/InboxList.tsx — AA-1333: the conversations of one page of the Inbox. A linked one shows names, the
// trip, the channel and the date, never an address or any text; an unmatched one shows who wrote and the first words
// (AA-1129), because without them nobody could tell whose it is. A row only opens on a click: each opened conversation is
// decrypted and written to the access log.
import { Mail, MessageSquare } from "lucide-react";
import { Badge, EmptyState, K, KitLink, ListButton, SPACE, TYPE } from "@/app/_kit";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, plural, t, type Lang, type MessageKey } from "@/lib/i18n";
import { inboxHref, type InboxPage, type InboxQuery, type InboxRow } from "@/lib/inbox";
import { isTextChannel } from "@/lib/messaging";

/** Who the conversation is with: the client, the supplier, else the sender of an unmatched one. */
export function rowName(c: InboxRow, lang: Lang): string {
  if (c.client_name) return c.client_name;
  if (c.supplier_name) return fmt(t(lang, "inbox.supplier"), { name: c.supplier_name });
  return c.sender || t(lang, c.unmatched ? "messages.unknownSender" : "inbox.clientUnnamed");
}

const muted = { fontSize: TYPE.caption, color: K.muted, overflowWrap: "anywhere" } as const;

/** The trip of a linked conversation; the subject and first words of an unmatched one. */
function About({ c, lang, locale }: { c: InboxRow; lang: Lang; locale: DateLocale }) {
  if (c.unmatched) {
    return (
      <span style={{ ...muted, display: "grid", gap: SPACE["2xs"] }} data-testid={`inbox-${c.conversation_id}-preview`}>
        {(c.subject || c.channel === "email") && <span style={{ color: K.ink }}>{c.subject || t(lang, "inbox.noSubject")}</span>}
        {c.preview && <span>{c.preview}</span>}
      </span>
    );
  }
  if (!c.trip) return <span style={muted}>{t(lang, "inbox.noTrip")}</span>;
  return (
    <span style={muted}>
      {c.trip.title}
      {c.trip.start_date && ` · ${formatDate(c.trip.start_date, locale)}`}
    </span>
  );
}

function Row({ c, open, onOpen, lang, locale }: { c: InboxRow; open: boolean; onOpen: (id: string) => void; lang: Lang; locale: DateLocale }) {
  const text = isTextChannel(c.channel);
  const Icon = text ? MessageSquare : Mail;
  return (
    <li style={{ listStyle: "none", borderBottom: `1px solid ${K.line}` }}>
      <ListButton
        selected={open}
        aria-current={open ? "true" : undefined}
        onClick={() => onOpen(c.conversation_id)}
        data-conversation={c.conversation_id}
        testId={`inbox-${c.conversation_id}`}
        style={{ display: "grid", gap: SPACE.xs, alignItems: "start", fontWeight: 400, padding: SPACE.md }}
      >
        <span style={{ display: "flex", gap: SPACE.sm, justifyContent: "space-between", alignItems: "baseline" }}>
          <span style={{ fontWeight: 600, overflowWrap: "anywhere", minWidth: 0 }}>{rowName(c, lang)}</span>
          <span style={{ ...muted, whiteSpace: "nowrap" }}>{formatDate(c.last_message_at.slice(0, 10), locale)}</span>
        </span>
        <About c={c} lang={lang} locale={locale} />
        <span style={{ ...muted, display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center" }}>
          <span style={{ display: "inline-flex", gap: SPACE.xs, alignItems: "center" }}>
            <Icon size={13} aria-hidden />
            {t(lang, `msg.channel.${text ? c.channel : "email"}` as MessageKey)}
          </span>
          <span>{plural(lang, "inbox.messages", c.message_count)}</span>
          {c.waiting_since && (
            <Badge tone="warning">{fmt(t(lang, "inbox.waiting"), { date: formatDate(c.waiting_since.slice(0, 10), locale) })}</Badge>
          )}
          {c.unmatched && <Badge tone="neutral">{t(lang, "inbox.notMatched")}</Badge>}
        </span>
      </ListButton>
    </li>
  );
}

function Empty({ query, lang }: { query: InboxQuery; lang: Lang }) {
  if (query.mine || query.channel) return <EmptyState title={t(lang, "inbox.empty.filtered")} />;
  return <EmptyState title={t(lang, `inbox.empty.${query.view}`)} description={t(lang, `inbox.empty.${query.view}.body`)} />;
}

export function InboxList({ page, query, keptDays, openId, onOpen, lang, locale }: {
  page: InboxPage;
  query: InboxQuery;
  keptDays: number | null;
  openId: string | null;
  onOpen: (id: string) => void;
  lang: Lang;
  locale: DateLocale;
}) {
  const rows = page.conversations;
  return (
    <div style={{ display: "grid", gap: SPACE.sm }}>
      {rows.some((c) => c.unmatched) && (
        <p style={{ ...muted, margin: 0 }} data-testid="inbox-unmatched-note">
          {t(lang, "inbox.unmatchedNote")}
          {keptDays !== null && ` ${fmt(t(lang, "inbox.keptDays"), { n: keptDays })}`}
        </p>
      )}
      {rows.length === 0 ? (
        <Empty query={query} lang={lang} />
      ) : (
        <ul style={{ margin: 0, padding: 0 }} aria-label={t(lang, "inbox.list")} data-testid="inbox-list">
          {rows.map((c) => (
            <Row key={c.conversation_id} c={c} open={c.conversation_id === openId} onOpen={onOpen} lang={lang} locale={locale} />
          ))}
        </ul>
      )}
      <div style={{ display: "flex", gap: SPACE.lg, fontSize: TYPE.small }}>
        {query.cursor && (
          <KitLink look="inline" href={inboxHref(query)} data-testid="inbox-newest">
            {t(lang, "inbox.newest")}
          </KitLink>
        )}
        {page.next_cursor && (
          <KitLink look="inline" href={inboxHref(query, { cursor: page.next_cursor })} data-testid="inbox-older">
            {t(lang, "inbox.older")}
          </KitLink>
        )}
      </div>
    </div>
  );
}
