"use client";
// web/components/settings/DataTrashView.tsx — Settings > Data and privacy > Trash (AA-942, card CRM-14; its own page since
// AA-1336, before: DataLifecycleView.tsx): the trash with Restore (the owner sees every item, the others what they
// deleted) and, for the owner, the clients archived after inactivity with Delete.
import { useRouter } from "next/navigation";
import { Badge, Button, DataTable, K, LoadError, SPACE, TYPE, useToast } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { DryRunLine, SendError, useLifecycleSend } from "@/components/settings/DataSend";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, MESSAGES, t, type Lang, type MessageKey } from "@/lib/i18n";
import { trashPager, trashPurgeLine, type LifecycleView, type TrashItem, type TrashPage } from "@/lib/lifecycle";

interface Props {
  view: LifecycleView;
  /** AA-1221: null when the trash read failed (never "Trash is empty"). */
  trash: TrashPage | null;
  /** AA-1129: the server render's clock (ISO), so the trash lines read the same on the server and in the browser. */
  now: string;
  lang: Lang;
  locale: DateLocale;
}

export function DataTrashView({ view, trash, now, lang, locale }: Props) {
  const router = useRouter();
  const { send, busy, error } = useLifecycleSend(lang);
  return (
    <div style={{ display: "grid", gap: SPACE.lg }}>
      <DryRunLine on={view.deletion_dry_run} lang={lang} />
      <SendError text={error} />
      <Panel title={t(lang, "data.trash")} testId="data-trash">
        {trash === null ? (
          <LoadError bare what={t(lang, "loadError.trash")} onRetry={() => router.refresh()} testId="data-trash-error" />
        ) : (
          <>
          <TrashList
            trash={trash.items}
            dryRun={view.deletion_dry_run}
            now={now}
            lang={lang}
            locale={locale}
            busy={busy}
            onRestore={(i) => send("POST", `trash/${i.kind}/${i.id}/restore`)}
          />
          <TrashPages page={trash} lang={lang} />
          </>
        )}
      </Panel>
      {view.role === "owner" && <ArchivedPanel view={view} lang={lang} locale={locale} />}
    </div>
  );
}

function ArchivedPanel({ view, lang, locale }: Pick<Props, "view" | "lang" | "locale">) {
  const { send, busy, error } = useLifecycleSend(lang);
  const toast = useToast();

  // AA-1218: deleting an archived client moves it to the trash (restorable for the trash window), so it goes at once
  // and the toast offers Undo (restore from the trash).
  async function deleteArchived(c: { traveler_id: string; display_name: string }) {
    if (!(await send("DELETE", `travelers/${c.traveler_id}`))) return;
    toast.success(fmt(t(lang, "data.archived.deleted"), { name: c.display_name, days: String(view.settings.trash_days) }), {
      duration: 10000,
      action: { label: t(lang, "confirm.undo"), onClick: () => void send("POST", `trash/traveler/${c.traveler_id}/restore`) },
    });
  }

  return (
    <Panel title={t(lang, "data.archived")} testId="data-archived">
      <p style={{ margin: `0 0 ${SPACE.sm}`, fontSize: TYPE.small, color: K.muted }}>{t(lang, "data.archived.help")}</p>
      {(view.archived_inactive ?? []).length === 0 ? (
        <p style={{ margin: 0, fontSize: TYPE.small }}>{t(lang, "data.archived.none")}</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: SPACE.sm }}>
          {(view.archived_inactive ?? []).map((c) => (
            <li key={c.traveler_id} style={{ display: "flex", gap: SPACE.sm, alignItems: "center", fontSize: TYPE.small, flexWrap: "wrap" }}>
              <a href={`/clients/${c.traveler_id}`}>{c.display_name}</a>
              <span style={{ color: K.muted }}>{formatDate(c.archived_at, locale, { year: true })}</span>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void deleteArchived(c)}>
                {t(lang, "data.archived.delete")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <SendError text={error} />
    </Panel>
  );
}

/** AA-1336: a trash longer than one page (the daily clean-up moves many old e-mails at once): what is shown, and links to
 *  the pages before and after, so every item can be restored until it is removed. */
function TrashPages({ page, lang }: { page: TrashPage; lang: Lang }) {
  const p = trashPager(page);
  if (!p) return null;
  const href = (from: number) => `/settings/data/trash${from ? `?trash_from=${from}` : ""}`;
  return (
    <nav aria-label={t(lang, "data.trash.pages")} data-testid="data-trash-pages" style={{ display: "flex", flexWrap: "wrap", gap: SPACE.md, marginTop: SPACE.sm, fontSize: TYPE.small, color: K.muted }}>
      <span>{fmt(t(lang, "data.trash.range"), { from: String(p.from), to: String(p.to), total: String(p.total) })}</span>
      {p.prev !== null && <a href={href(p.prev)}>{t(lang, "clients.prev")}</a>}
      {p.next !== null && <a href={href(p.next)}>{t(lang, "clients.next")}</a>}
    </nav>
  );
}

/** AA-1129 (S283 rows 13, 14): the trash as a kit DataTable (134 rows made the page 20,000 px tall), each row saying what
 *  its removal date means while deletion is a dry run (`now` is the server render's clock, so both renders agree). */
function TrashList({
  trash,
  dryRun,
  now,
  lang,
  locale,
  busy,
  onRestore,
}: {
  trash: TrashItem[];
  dryRun: boolean;
  now: string;
  lang: Lang;
  locale: DateLocale;
  busy: boolean;
  onRestore: (item: TrashItem) => void;
}) {
  if (trash.length === 0) return <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "data.trash.empty")}</p>;
  return (
    <>
      {dryRun && (
        <p data-testid="data-trash-dry-run" style={{ margin: `0 0 ${SPACE.sm}`, fontSize: TYPE.small, color: K.muted }}>
          {t(lang, "data.trash.dryRunNote")}
        </p>
      )}
      <DataTable<TrashItem>
        data={trash}
        columns={[
          { id: "kind", header: t(lang, "data.trash.col.kind"), accessorFn: (i) => trashKindLabel(lang, i.kind), cell: ({ getValue }) => <Badge tone="neutral">{String(getValue())}</Badge> },
          { id: "item", header: t(lang, "data.trash.col.item"), accessorFn: (i) => i.label ?? t(lang, "data.trash.untitled"), cell: ({ getValue }) => <span style={{ color: K.ink, overflowWrap: "anywhere" }}>{String(getValue())}</span> },
          {
            id: "removal",
            header: t(lang, "data.trash.col.removal"),
            accessorFn: (i) => i.purge_after,
            cell: ({ row }) => <span style={{ color: K.muted }}>{trashPurgeLine(row.original.purge_after, dryRun, now, lang, locale)}</span>,
          },
          {
            id: "actions",
            header: "",
            enableSorting: false,
            meta: { align: "right", hideLabelOnCard: true },
            cell: ({ row }) => (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRestore(row.original)}>
                {t(lang, "data.trash.restore")}
              </Button>
            ),
          },
        ]}
        tableId="crm-data-trash"
        getRowId={(i) => `${i.kind}:${i.id}`}
        rowTestId={() => "data-trash-item"}
        searchable={trash.length > 10}
        pageSize={10}
        pageSizeOptions={[10, 25, 50]}
        compact
      />
    </>
  );
}

/** AA-1221 (S300 audit batch 7: 34 trash rows read "UNDEFINED"): the word of a trash kind; a kind the API added before
 * its copy reads "Other item". tests/aa1221SenderCopy.test.ts fails while a kind of api/app/lifecycle/trash.py has no
 * English or Vietnamese message. */
export function trashKindLabel(lang: Lang, kind: string): string {
  const key = `data.trash.kind.${kind}`;
  return key in MESSAGES.en ? t(lang, key as MessageKey) : t(lang, "data.trash.kind.other");
}
