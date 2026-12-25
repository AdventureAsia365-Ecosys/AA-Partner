// web/app/(crm)/settings/pricing/page.tsx — Settings > Pricing (AA-1066, crm-048): the age bands of traveller prices,
// the discount staff may give without the owner's approval, and the retail price rules the builder applies to a new
// AA product's suggested sell. Owner only: other roles see the kit lock note (AA-1240) without calling the API.
import { ErrorState, RoleLockNote } from "@/app/_kit";
import { PricingSettingsForm } from "@/components/proposals/PricingSettingsForm";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import type { PricingSettings } from "@/lib/retailPricing";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function PricingSettingsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const head = { title: t(ctx.lang, "pricingSettings.title"), subtitle: t(ctx.lang, "pricingSettings.subtitle") };
  if (ctx.role !== "owner") {
    return (
      <SettingsPage testId="crm-pricing-settings" {...head}>
        <RoleLockNote need="see" role={t(ctx.lang, "roleGate.agencyOwner")} testId="pricing-owner-only" />
      </SettingsPage>
    );
  }
  const { session } = await serverContext();
  if (!session) return null;
  const view = await crmCall<PricingSettings>(ctx.cfg, session, "GET", "settings/pricing");
  return (
    <SettingsPage testId="crm-pricing-settings" {...head}>
      {view.ok ? <PricingSettingsForm view={view.data} lang={ctx.lang} locale={ctx.locale} /> : <ErrorState message={t(ctx.lang, "error.api")} />}
    </SettingsPage>
  );
}
