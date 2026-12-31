"use client";
// web/components/settings/DataLifecycleView.tsx — Settings > Data and privacy (AA-942, card CRM-14). The rules table for
// everyone; for the owner: trash window and archive setting, legal holds, the trash with Restore, clients archived
// after inactivity (Delete), the last lifecycle runs and leaving AA Partner (OffboardingPanel: export, download, typed
// erase; an export or deletion request AA raised shows with Confirm / Decline, AA-941, crm-011). Writes go
// through the BFF allow-list (lib/bff.ts), which refuses cross-site writes first. AA-1240: the other roles read the
// trash window and archive setting (fields disabled, no Save) under the page's kit lock note (settings/data/page.tsx).
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, DataTable, K, LoadError, SPACE, TYPE, useToast } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { SectionResult, type SectionMessage } from "@/components/settings/SettingsSection";
import { OffboardingPanel } from "@/components/settings/OffboardingPanel";
import { useConfirm } from "@/components/useConfirm";
import { useUnsaved, useUnsavedFlag } from "@/components/settings/UnsavedGuard";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, MESSAGES, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  accountingYears,
  inputRange,
  ruleWindow,
  settingRanges,
  totalCount,
  trashPager,
  trashPurgeLine,
  type Hold,
  type LifecycleView,
  type Rule,
  type TrashItem,
  type TrashPage,
} from "@/lib/lifecycle";

const field: React.CSSProperties = {
  font: "inherit",
  fontSize: 13,
  padding: "7px 9px",
  borderRadius: 8,
  border: `1px solid ${K.line2}`,
  background: K.card,
  color: K.ink,
  boxSizing: "border-box",
};

export function DataLifecycleView({
  view,
  trash,
  tenantId,
  now,
  lang,
  locale,
}: {
  view: LifecycleView;
  /** AA-1221: null when the trash read failed (never "Trash is empty"). */
  trash: TrashPage | null;
  tenantId: string;
  /** AA-1129: the server render's clock (ISO), so the trash lines read the same on the server and in the browser. */
  now: string;
  lang: Lang;
  locale: DateLocale;
}) {
  const router = useRouter();
  const owner = view.role === "owner";
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ranges = settingRanges(view);
  const trashInput = inputRange(ranges.trash_days, view.settings.trash_days);
  const archiveInput = inputRange(ranges.auto_archive_months, view.settings.auto_archive_months);
  const [trashDays, setTrashDays] = useState(String(view.settings.trash_days));
  const [archiveMonths, setArchiveMonths] = useState(String(view.settings.auto_archive_months));
  const { markSaved } = useUnsaved({ trashDays, archiveMonths });
  const [settingsMessage, setSettingsMessage] = useState<SectionMessage>(null); // AA-1335: beside its own Save
  const [holdScope, setHoldScope] = useState<Hold["scope"]>("tenant");
  const [holdSubject, setHoldSubject] = useState("");
  useUnsavedFlag(holdScope !== "tenant" && holdSubject.trim() !== ""); // hidden for the whole agency
  const [holdReason, setHoldReason] = useState(view.hold_reasons[0] ?? "other");
  const tr = (key: string) => t(lang, key as MessageKey);
  const toast = useToast();
  const { confirm, dialog } = useConfirm();

  // AA-1218: releasing a legal hold lets the deletion rules run again on what it held; it waits for a confirm.
  async function releaseHold(h: Hold) {
    const ok = await confirm({
      title: fmt(t(lang, "data.confirm.releaseTitle"), { scope: tr(`data.hold.scope.${h.scope}`) }),
      body: t(lang, "data.confirm.releaseBody"),
      confirmLabel: t(lang, "data.hold.release"),
      destructive: true,
      testId: "data-hold-release-confirm",
    });
    if (ok !== null) await send("POST", `lifecycle/holds/${h.hold_id}/release`);
  }

  // AA-1218: deleting an archived client moves it to the trash (restorable for the trash window), so it goes at once
  // and the toast offers Undo (restore from the trash).
  async function deleteArchived(c: { traveler_id: string; display_name: string }) {
    if (!(await send("DELETE", `travelers/${c.traveler_id}`))) return;
    toast.success(fmt(t(lang, "data.archived.deleted"), { name: c.display_name, days: String(view.settings.trash_days) }), {
      duration: 10000,
      action: { label: t(lang, "confirm.undo"), onClick: () => void send("POST", `trash/traveler/${c.traveler_id}/restore`) },
    });
  }

  async function send(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown, refused: (text: string) => void = setError) {
    setError(null);
    setBusy(true);
    const res = await bffSend(method, path, body);
    setBusy(false);
    if (!res.ok) refused(res.detail === "deletion_dry_run" ? t(lang, "data.dryRun") : t(lang, "data.error"));
    else router.refresh();
    return res.ok;
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {view.deletion_dry_run && (
        <p data-testid="data-dry-run" style={{ margin: 0, fontSize: 13, color: K.amber }}>
          {t(lang, "data.dryRun")}
        </p>
      )}
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: 13, color: K.danger }}>
          {error}
        </p>
      )}

      <Panel title={t(lang, "data.rules")} testId="data-rules">
        {/* AA-1008 (S6f): the kit DataTable (no raw <table> in page code). */}
        <DataTable<Rule>
          data={view.rules}
          columns={[
            { id: "data", header: t(lang, "data.col.data"), accessorFn: (r) => tr(`data.rule.${r.code}`), cell: ({ getValue }) => <span style={{ color: K.ink }}>{String(getValue())}</span> },
            { id: "kept", header: t(lang, "data.col.kept"), enableSorting: false, cell: ({ row }) => ruleWindow(row.original, view.settings, lang) },
            { id: "how", header: t(lang, "data.col.how"), accessorFn: (r) => fmt(tr(`data.how.${r.mechanism}`), { years: accountingYears(view) }), cell: ({ getValue }) => <span style={{ color: K.muted }}>{String(getValue())}</span> },
          ]}
          tableId="crm-data-rules"
          getRowId={(r) => r.code}
          rowTestId={() => "data-rule"}
          searchable={false}
          paginate={false}
          compact
        />
      </Panel>

      <Panel title={t(lang, "data.settings")} testId="data-settings">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!owner) return;
            setSettingsMessage(null);
            const saved = await send("PATCH", "lifecycle/settings", {
              trash_days: Number(trashDays),
              auto_archive_months: Number(archiveMonths),
            }, (text) => setSettingsMessage({ tone: "danger", text }));
            if (!saved) return;
            markSaved();
            setSettingsMessage({ tone: "success", text: t(lang, "data.settingsSaved") });
          }}
          style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}
        >
          <label style={{ display: "grid", gap: 4, fontSize: 13, flex: "1 1 260px" }}>
            {fmt(t(lang, "data.trashDays"), { min: String(ranges.trash_days.min), max: String(ranges.trash_days.max) })}
            <input type="number" min={trashInput.min} max={trashInput.max} value={trashDays} onChange={(e) => setTrashDays(e.target.value)} style={field} disabled={!owner} data-testid="data-trash-days" />
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: 13, flex: "1 1 260px" }}>
            {fmt(t(lang, "data.autoArchive"), { min: String(ranges.auto_archive_months.min), max: String(ranges.auto_archive_months.max) })}
            <input type="number" min={archiveInput.min} max={archiveInput.max} value={archiveMonths} onChange={(e) => setArchiveMonths(e.target.value)} style={field} disabled={!owner} data-testid="data-archive-months" />
          </label>
          {owner && (
            <Button type="submit" variant="primary" disabled={busy}>
              {t(lang, "data.save")}
            </Button>
          )}
        </form>
        <SectionResult message={settingsMessage} />
      </Panel>

      {owner && (
        <Panel title={t(lang, "data.holds")} testId="data-holds">
          <p style={{ margin: "0 0 10px", fontSize: 13, color: K.muted }}>{t(lang, "data.holdsHelp")}</p>
          {(view.holds ?? []).length === 0 ? (
            <p style={{ margin: "0 0 10px", fontSize: 13 }}>{t(lang, "data.hold.none")}</p>
          ) : (
            <ul style={{ listStyle: "none", padding: 0, margin: "0 0 10px", display: "grid", gap: 6 }}>
              {(view.holds ?? []).map((h) => (
                <li key={h.hold_id} data-testid="data-hold" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
                  <Badge tone={h.status === "active" ? "warning" : "neutral"}>
                    {h.status === "active" ? tr(`data.hold.scope.${h.scope}`) : t(lang, "data.hold.released")}
                  </Badge>
                  <span>{tr(`data.hold.reason.${h.reason_code}`)}</span>
                  {h.subject_id && <code style={{ fontSize: 12, color: K.muted }}>{h.subject_id.slice(0, 8)}</code>}
                  <span style={{ color: K.muted }}>{formatDate(h.created_at, locale, { year: true })}</span>
                  {h.placed_by_aa && <Badge tone="info">{t(lang, "data.hold.byAa")}</Badge>}
                  {h.status === "active" && !h.placed_by_aa && (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void releaseHold(h)}>
                      {t(lang, "data.hold.release")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await send("POST", "lifecycle/holds", {
                scope: holdScope,
                subject_id: holdScope === "tenant" ? null : holdSubject.trim(),
                reason_code: holdReason,
              });
              if (ok) setHoldSubject("");
            }}
            style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}
          >
            <select value={holdScope} onChange={(e) => setHoldScope(e.target.value as Hold["scope"])} style={field} aria-label={t(lang, "data.hold.scopeLabel")}>
              {(["tenant", "trip", "traveler"] as const).map((s) => (
                <option key={s} value={s}>
                  {tr(`data.hold.scope.${s}`)}
                </option>
              ))}
            </select>
            {holdScope !== "tenant" && (
              <input value={holdSubject} onChange={(e) => setHoldSubject(e.target.value)} placeholder={t(lang, "data.hold.subject")} style={{ ...field, minWidth: 280 }} />
            )}
            <select value={holdReason} onChange={(e) => setHoldReason(e.target.value)} style={field} aria-label={t(lang, "data.hold.reasonLabel")}>
              {view.hold_reasons.map((r) => (
                <option key={r} value={r}>
                  {tr(`data.hold.reason.${r}`)}
                </option>
              ))}
            </select>
            <Button type="submit" disabled={busy || (holdScope !== "tenant" && !holdSubject.trim())}>
              {t(lang, "data.hold.add")}
            </Button>
          </form>
        </Panel>
      )}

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

      {owner && (
        <Panel title={t(lang, "data.archived")} testId="data-archived">
          <p style={{ margin: "0 0 10px", fontSize: 13, color: K.muted }}>{t(lang, "data.archived.help")}</p>
          {(view.archived_inactive ?? []).length === 0 ? (
            <p style={{ margin: 0, fontSize: 13 }}>{t(lang, "data.archived.none")}</p>
          ) : (
            <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 6 }}>
              {(view.archived_inactive ?? []).map((c) => (
                <li key={c.traveler_id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, flexWrap: "wrap" }}>
                  <a href={`/clients/${c.traveler_id}`}>{c.display_name}</a>
                  <span style={{ color: K.muted }}>{formatDate(c.archived_at, locale, { year: true })}</span>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void deleteArchived(c)}>
                    {t(lang, "data.archived.delete")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}

      {owner && (
        <Panel title={t(lang, "data.runs")} testId="data-runs">
          {(view.runs ?? []).length === 0 ? (
            <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{t(lang, "data.runs.none")}</p>
          ) : (
            <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 4, fontSize: 13 }}>
              {(view.runs ?? []).map((r) => (
                <li key={r.at}>
                  {formatDate(r.at, locale, { year: true })} · {r.dry_run ? t(lang, "data.runs.dry") : t(lang, "data.runs.applied")} ·{" "}
                  {fmt(t(lang, "data.runs.items"), { n: totalCount(r.counts) })}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}

      {owner && (
        <OffboardingPanel
          offboarding={view.offboarding ?? null}
          backupPurgeDays={view.backup_purge_days}
          coolOffHours={view.offboarding_cool_off_hours ?? 0}
          accountingRecords={view.accounting_records ?? []}
          accountingYears={accountingYears(view)}
          tenantId={tenantId}
          lang={lang}
          locale={locale}
        />
      )}
      {dialog}
    </div>
  );
}

/** AA-1336: a trash longer than one page (the daily clean-up moves many old e-mails at once): what is shown, and links to
 *  the pages before and after, so every item can be restored until it is removed. */
function TrashPages({ page, lang }: { page: TrashPage; lang: Lang }) {
  const p = trashPager(page);
  if (!p) return null;
  const href = (from: number) => `/settings/data${from ? `?trash_from=${from}` : ""}`;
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
  if (trash.length === 0) return <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{t(lang, "data.trash.empty")}</p>;
  return (
    <>
      {dryRun && (
        <p data-testid="data-trash-dry-run" style={{ margin: "0 0 10px", fontSize: 13, color: K.muted }}>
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
