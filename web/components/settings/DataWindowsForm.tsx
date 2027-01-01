"use client";
// web/components/settings/DataWindowsForm.tsx — Settings > Data and privacy: the agency's two windows (AA-942): how long
// the trash keeps an item, and after how many months without a trip a client is archived. The owner changes them; AA-1240:
// the other roles read them (fields disabled, no Save) under the page's kit lock note (settings/data/page.tsx).
import { useState } from "react";
import { Button, Input, SPACE, TYPE } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { useLifecycleSend } from "@/components/settings/DataSend";
import { SectionResult, type SectionMessage } from "@/components/settings/SettingsSection";
import { useUnsaved } from "@/components/settings/UnsavedGuard";
import { fmt, t, type Lang } from "@/lib/i18n";
import { inputRange, settingRanges, type LifecycleView } from "@/lib/lifecycle";

export function DataWindowsForm({ view, lang }: { view: LifecycleView; lang: Lang }) {
  const { send, busy } = useLifecycleSend(lang);
  const owner = view.role === "owner";
  const ranges = settingRanges(view);
  const trashInput = inputRange(ranges.trash_days, view.settings.trash_days);
  const archiveInput = inputRange(ranges.auto_archive_months, view.settings.auto_archive_months);
  const [trashDays, setTrashDays] = useState(String(view.settings.trash_days));
  const [archiveMonths, setArchiveMonths] = useState(String(view.settings.auto_archive_months));
  const { markSaved } = useUnsaved({ trashDays, archiveMonths });
  const [settingsMessage, setSettingsMessage] = useState<SectionMessage>(null); // AA-1335: beside its own Save

  return (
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
        style={{ display: "flex", gap: SPACE.md, flexWrap: "wrap", alignItems: "flex-end" }}
      >
        <label style={{ display: "grid", gap: SPACE.xs, fontSize: TYPE.small, flex: "1 1 260px" }}>
          {fmt(t(lang, "data.trashDays"), { min: String(ranges.trash_days.min), max: String(ranges.trash_days.max) })}
          <Input type="number" min={trashInput.min} max={trashInput.max} value={trashDays} onChange={(e) => setTrashDays(e.target.value)} disabled={!owner} data-testid="data-trash-days" />
        </label>
        <label style={{ display: "grid", gap: SPACE.xs, fontSize: TYPE.small, flex: "1 1 260px" }}>
          {fmt(t(lang, "data.autoArchive"), { min: String(ranges.auto_archive_months.min), max: String(ranges.auto_archive_months.max) })}
          <Input type="number" min={archiveInput.min} max={archiveInput.max} value={archiveMonths} onChange={(e) => setArchiveMonths(e.target.value)} disabled={!owner} data-testid="data-archive-months" />
        </label>
        {owner && (
          <Button type="submit" variant="primary" disabled={busy}>
            {t(lang, "data.save")}
          </Button>
        )}
      </form>
      <SectionResult message={settingsMessage} />
    </Panel>
  );
}
