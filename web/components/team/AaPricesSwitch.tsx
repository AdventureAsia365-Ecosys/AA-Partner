"use client";
// web/components/team/AaPricesSwitch.tsx — AA-1395 (root ADR 0025 d8, Note S308 decision 6): Settings > Team, the
// owner's "AA prices for every member" switch (crm.tenant_settings.aa_prices_all_members, crm-105, on by default). On:
// assistants and Content studio viewers read AA's prices to the agency, read only; off: the owner and agents only. The
// agency's margin and commission are never shown to them either way. PUT /crm/v1/settings/aa-prices (owner only, one
// audit event naming the field); the API re-reads the switch on every price read.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Checkbox, K, SPACE, TYPE, useHydrated } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { AA_PRICES_SETTING_PATH } from "@/lib/agencyToday";
import { useUnsavedFlag } from "@/components/settings/UnsavedGuard";
import { bffSend } from "@/lib/bffClient";
import { t, type Lang } from "@/lib/i18n";

export function AaPricesSwitch({ on, lang }: { on: boolean; lang: Lang }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [value, setValue] = useState(on);
  useUnsavedFlag(value !== on);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "danger" | "success"; text: string } | null>(null);

  async function save() {
    setBusy(true);
    setMessage(null);
    const res = await bffSend("PUT", AA_PRICES_SETTING_PATH, { aa_prices_all_members: value });
    setBusy(false);
    if (!res.ok) {
      if (!res.redirecting) setMessage({ tone: "danger", text: t(lang, "aaPricesSetting.error") });
      return;
    }
    setMessage({ tone: "success", text: t(lang, "aaPricesSetting.saved") });
    router.refresh();
  }

  return (
    <Panel title={t(lang, "aaPricesSetting.title")} testId="aa-prices-setting">
      <form
        data-hydrated={hydrated ? "true" : undefined}
        style={{ display: "grid", gap: SPACE.md }}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }}>{t(lang, "aaPricesSetting.help")}</p>
        <Checkbox
          checked={value}
          onChange={(e) => setValue(e.target.checked)}
          label={t(lang, "aaPricesSetting.label")}
          data-testid="aa-prices-setting-on"
        />
        {message && (
          <p role="status" style={{ margin: 0, fontSize: TYPE.small, color: message.tone === "danger" ? K.danger : K.success }}>
            {message.text}
          </p>
        )}
        <div>
          <Button type="submit" size="sm" disabled={!hydrated || busy || value === on} testId="aa-prices-setting-save">
            {t(lang, "aaPricesSetting.save")}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
