"use client";
// web/components/ledger/FxRatesForm.tsx — Settings > Currency and exchange rates, "Your exchange rates" (AA-944; its own
// section since AA-1335, before in PaymentsView): the owner's own rates of a day and the form that adds one (POST
// fx/overrides), with its own result line. Owner only.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field, Input, SPACE, TYPE } from "@/app/_kit";
import { DateInput } from "@/components/DateInput";
import { SettingsSection, type SectionMessage } from "@/components/settings/SettingsSection";
import { useTouched, useUnsaved } from "@/components/settings/UnsavedGuard";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import { errorKey, type FxOverride } from "@/lib/ledger";

const EMPTY = { base: "USD", quote: "", rate: "" };

export function FxRatesForm({ overrides, lang, locale }: { overrides: FxOverride[]; lang: Lang; locale: DateLocale }) {
  const router = useRouter();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [form, setForm] = useState(EMPTY);
  const [added, setAdded] = useState(0); // a new key empties the date field after a rate is added
  const { markSaved } = useUnsaved(form);
  const date = useTouched(); // the date field keeps its own value
  const [message, setMessage] = useState<SectionMessage>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value });

  async function add(element: HTMLFormElement) {
    const day = String(new FormData(element).get("rate_date") ?? "");
    setBusy(true);
    setMessage(null);
    const res = await bffSend("POST", "fx/overrides", {
      base: form.base.toUpperCase(),
      quote: form.quote.toUpperCase(),
      rate: form.rate.replace(/[\s,]/g, ""),
      rate_date: day || null,
    });
    setBusy(false);
    if (!res.ok) {
      setMessage({ tone: "danger", text: tr(res.status === 422 ? "payments.invalid" : errorKey(res.detail)) });
      return;
    }
    setForm(EMPTY);
    markSaved(EMPTY);
    date.clear();
    setAdded(added + 1);
    setMessage({ tone: "success", text: tr("payments.rateSaved") });
    router.refresh();
  }

  return (
    <SettingsSection title={tr("payments.overrides")} help={tr("payments.overridesHelp")} testId="payments-overrides" saveLabel={tr("payments.addOverride")} busy={busy} message={message} onSave={add}>
      {overrides.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: SPACE.lg, fontSize: TYPE.small }}>
          {overrides.map((o) => (
            <li key={o.fx_rate_override_id}>
              {formatDate(o.rate_date, locale)}: 1 {o.base} = {o.rate} {o.quote}
            </li>
          ))}
        </ul>
      )}
      <div style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap" }}>
        <Field label={tr("payments.base")}>
          <Input size="sm" name="base" maxLength={3} required style={{ width: 80 }} value={form.base} onChange={set("base")} />
        </Field>
        <Field label={tr("payments.quote")}>
          <Input size="sm" name="quote" maxLength={3} placeholder="EUR" required style={{ width: 80 }} value={form.quote} onChange={set("quote")} />
        </Field>
        <Field label={tr("payments.rate")}>
          <Input size="sm" name="rate" inputMode="decimal" required style={{ width: 130 }} value={form.rate} onChange={set("rate")} />
        </Field>
      </div>
      <div onChange={date.onChange}>
        <DateInput key={added} locale={locale} name="rate_date" label={tr("payments.date")} readAs={tr("settings.readAs")} invalid={tr("settings.invalidDate")} />
      </div>
    </SettingsSection>
  );
}
