"use client";
// web/components/ledger/BookingMoneyForm.tsx — Settings > Currency and exchange rates, "Booking lines" (AA-944; design v3
// R17, R18; AA-1096 S280; its own component since AA-1335, before in PaymentsView): base currency, refund approval limit,
// booking validation (Off / Basic / Strict, Basic by default) and exchange rates automatic or manual, saved together by
// PUT settings/payments. Owner only (the page shows other roles why). A changed base currency never re-converts
// confirmed lines: the stored base amounts stay as frozen.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CurrencySelect, Field, Input, K, Radio, SPACE, TYPE } from "@/app/_kit";
import { SettingsSection, type SectionMessage } from "@/components/settings/SettingsSection";
import { useUnsaved } from "@/components/settings/UnsavedGuard";
import { bffSend } from "@/lib/bffClient";
import { enabledCurrencies, hasCurrencyChoice } from "@/lib/currencies";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { errorKey, thresholdInput, type PaymentSettings } from "@/lib/ledger";

export function BookingMoneyForm({ settings, lang }: { settings: PaymentSettings; lang: Lang }) {
  const router = useRouter();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [form, setForm] = useState({
    base: settings.base_currency,
    threshold: settings.refund_owner_threshold_base,
    level: settings.booking_validation_level as string,
    fxMode: settings.fx_mode as string,
  });
  const { markSaved } = useUnsaved(form);
  const [message, setMessage] = useState<SectionMessage>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    // undefined: an API before AA-1096 has no limit, so none is sent
    const threshold = form.threshold === undefined ? undefined : thresholdInput(form.threshold);
    if (threshold === null) {
      setMessage({ tone: "danger", text: tr("payments.thresholdInvalid") });
      return;
    }
    setBusy(true);
    setMessage(null);
    const res = await bffSend("PUT", "settings/payments", {
      base_currency: form.base,
      booking_validation_level: form.level,
      fx_mode: form.fxMode,
      ...(threshold === undefined ? {} : { refund_owner_threshold_base: threshold }),
    });
    setBusy(false);
    if (!res.ok) {
      setMessage({ tone: "danger", text: tr(res.status === 422 ? "payments.invalid" : errorKey(res.detail)) });
      return;
    }
    markSaved();
    setMessage({ tone: "success", text: tr("payments.saved") });
    router.refresh();
  }

  // AA-1191: the base currency is picked from the enabled currencies only (USD only: no picker); a saved base currency
  // that is not enabled is kept as it is.
  const enabled = enabledCurrencies(settings.enabled_currencies);
  const canPick = hasCurrencyChoice(settings.enabled_currencies) && enabled.includes(settings.base_currency);
  return (
    <SettingsSection
      title={tr("payments.ledger")}
      testId="payments-settings"
      saveLabel={tr("ledger.save")}
      busy={busy}
      message={message}
      onSave={save}
      footer={
        <a href={settings.attribution.url} target="_blank" rel="noreferrer" style={{ fontSize: TYPE.caption, color: K.muted }}>
          {settings.attribution.text}
        </a>
      }
    >
      {canPick && (
        <Field label={tr("payments.baseCurrency")} hint={tr("payments.baseHelp")}>
          {/* AA-1219: the kit currency picker */}
          <CurrencySelect size="sm" name="base_currency" value={form.base} onChange={(e) => setForm({ ...form, base: e.target.value })} enabled={enabled} />
        </Field>
      )}
      {form.threshold !== undefined && (
        <Field label={fmt(tr("payments.threshold"), { currency: settings.base_currency })} hint={tr("payments.thresholdHelp")}>
          <Input
            size="sm"
            inputMode="decimal"
            maxLength={14}
            style={{ maxWidth: 200 }}
            value={form.threshold}
            onChange={(e) => setForm({ ...form, threshold: e.target.value })}
            data-testid="payments-threshold"
          />
        </Field>
      )}
      <Field label={tr("payments.level")} as="div">
        <div style={{ display: "grid", gap: SPACE.xs }}>
          {settings.levels.map((level) => (
            <Radio
              key={level}
              name="booking_validation_level"
              value={level}
              checked={form.level === level}
              onChange={() => setForm({ ...form, level })}
              label={`${tr(`ledger.level.${level}`)}: ${tr(`payments.level.${level}`)}`}
            />
          ))}
        </div>
      </Field>
      <Field label={tr("payments.fxMode")} as="div">
        <div style={{ display: "grid", gap: SPACE.xs }}>
          {(["automatic", "manual"] as const).map((mode) => (
            <Radio key={mode} name="fx_mode" value={mode} checked={form.fxMode === mode} onChange={() => setForm({ ...form, fxMode: mode })} label={tr(`payments.fxMode.${mode}`)} />
          ))}
        </div>
      </Field>
    </SettingsSection>
  );
}
