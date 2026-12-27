"use client";
// web/components/team/AaPricesSwitch.tsx — AA-1395 (root ADR 0025 d8, Note S308 decision 6): Settings > Team, the
// owner's "AA prices for every member" switch (crm.tenant_settings.aa_prices_all_members, crm-105, on by default). On:
// assistants and Content studio viewers read AA's prices to the agency, read only; off: the owner and agents only. The
// agency's margin and commission are never shown to them either way. PUT /crm/v1/settings/aa-prices (owner only, one
// audit event naming the field); the API re-reads the switch on every price read.
import { useRouter } from "next/navigation";
import { Checkbox, SettingsSection, useKitForm } from "@/app/_kit";
import { AA_PRICES_SETTING_PATH } from "@/lib/agencyToday";
import { bffSend } from "@/lib/bffClient";
import { t, type Lang } from "@/lib/i18n";

/** AA-1238: saved by the page's one Save (kit SettingsPage). */
export function AaPricesSwitch({ on, lang }: { on: boolean; lang: Lang }) {
  const router = useRouter();
  const form = useKitForm({
    initial: { on },
    onSubmit: async (v) => {
      const res = await bffSend("PUT", AA_PRICES_SETTING_PATH, { aa_prices_all_members: v.on });
      if (!res.ok) return { ok: false, message: res.redirecting ? undefined : t(lang, "aaPricesSetting.error") };
      router.refresh();
      return { ok: true, message: t(lang, "aaPricesSetting.saved") };
    },
  });
  return (
    <SettingsSection title={t(lang, "aaPricesSetting.title")} description={t(lang, "aaPricesSetting.help")} form={form} testId="aa-prices-setting">
      <Checkbox
        {...form.check("on")}
        label={t(lang, "aaPricesSetting.label")}
        data-testid="aa-prices-setting-on"
      />
    </SettingsSection>
  );
}
