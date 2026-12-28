// web/app/(crm)/settings/payments/prices/page.tsx — Settings > Markup and rounding (AA-1030, AA-1152; its own page since
// AA-1335): the retail markup on AA products, the rounding steps and the prices on the agency's planner. The age bands
// and price rules are Settings > Pricing.
import { RetailMarkupForm, type RetailMarkupView } from "@/components/proposals/RetailMarkupForm";
import { MoneySettingsPage, Section } from "@/components/settings/MoneySettingsPage";
import { PlannerPricesForm } from "@/components/settings/PlannerPricesForm";
import type { PlannerPricesView } from "@/lib/aaAddons";

export const dynamic = "force-dynamic";

export default function SuggestedPricesSettingsPage() {
  return MoneySettingsPage({
    page: "prices",
    render: async ({ read, lang }) => {
      const [markup, planner] = await Promise.all([read<RetailMarkupView>("settings/retail-markup"), read<PlannerPricesView>("settings/planner-prices")]);
      return (
        <>
          <Section result={markup} title="markup.title" testId="retail-markup" lang={lang}>
            {(data) => <RetailMarkupForm view={data} lang={lang} />}
          </Section>
          <Section result={planner} title="plannerPrices.title" testId="planner-prices" lang={lang}>
            {(data) => <PlannerPricesForm view={data} lang={lang} />}
          </Section>
        </>
      );
    },
  });
}
