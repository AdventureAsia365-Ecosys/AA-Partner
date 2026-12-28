"use client";
// web/components/settings/PlannerPricesForm.tsx — Settings > Markup and rounding, "Prices on my planner and rounding" (AA-1152;
// S285 decision B2 option C, crm-086). The owner picks the rounding step per currency of every price the CRM suggests
// (AA items in proposals and the "from" prices on its trip planner: always rounded up, per traveller) from the steps AA
// offers, and switches the prices on its planner on or off. The API queues a planner publish after each save. Owner
// only (the page shows other roles why).
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Checkbox, Field, K, Select, SPACE, TYPE } from "@/app/_kit";
import { SettingsSection, type SectionMessage } from "@/components/settings/SettingsSection";
import { useUnsaved } from "@/components/settings/UnsavedGuard";
import { changedSteps, type PlannerPricesView } from "@/lib/aaAddons";
import { bffSend } from "@/lib/bffClient";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";

export function PlannerPricesForm({ view, lang }: { view: PlannerPricesView; lang: Lang }) {
  const router = useRouter();
  const tr = (key: string, vars: Record<string, string> = {}) => fmt(t(lang, key as MessageKey), vars);
  const [show, setShow] = useState(view.show_planner_prices);
  const [picked, setPicked] = useState<Record<string, string>>(() =>
    Object.fromEntries(view.currencies.map((c) => [c.currency, c.chosen ? c.step : ""])),
  );
  const { markSaved } = useUnsaved({ show, picked });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<SectionMessage>(null);

  async function save() {
    setBusy(true);
    setMessage(null);
    const res = await bffSend("PUT", "settings/planner-prices", { steps: changedSteps(view.currencies, picked), show_planner_prices: show });
    setBusy(false);
    if (!res.ok) {
      const b = res.body as { currency?: unknown } | undefined;
      const text =
        res.detail === "invalid_round_step" && typeof b?.currency === "string"
          ? tr("plannerPrices.errorStep", { currency: b.currency })
          : tr("plannerPrices.error");
      if (!res.redirecting) setMessage({ tone: "danger", text });
      return;
    }
    markSaved();
    setMessage({ tone: "success", text: tr("plannerPrices.saved") });
    router.refresh();
  }

  return (
    <SettingsSection
      title={tr("plannerPrices.title")}
      help={tr("plannerPrices.help")}
      testId="planner-prices"
      saveLabel={tr("plannerPrices.save")}
      busy={busy}
      message={message}
      onSave={save}
    >
      <div style={{ display: "grid", gap: SPACE.xs }}>
        <Checkbox checked={show} onChange={(e) => setShow(e.target.checked)} label={tr("plannerPrices.show")} data-testid="planner-prices-show" />
        <p style={{ margin: 0, color: K.muted, fontSize: TYPE.caption }}>{tr("plannerPrices.showHelp")}</p>
      </div>
      <div style={{ display: "grid", gap: SPACE.md, gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))" }}>
        {view.currencies.map((c) => (
          <Field key={c.currency} label={tr("plannerPrices.step", { currency: c.currency })}>
            <Select
              size="sm"
              value={picked[c.currency] ?? ""}
              onChange={(e) => setPicked({ ...picked, [c.currency]: e.target.value })}
              options={[{ value: "", label: tr("plannerPrices.default", { step: c.default }) }, ...c.choices.map((s) => ({ value: s, label: `${s} ${c.currency}` }))]}
              data-testid={`planner-prices-step-${c.currency}`}
            />
          </Field>
        ))}
      </div>
    </SettingsSection>
  );
}
