// web/app/(crm)/settings/payments/currency/page.tsx — Settings > Currency and exchange rates (AA-944, AA-1096; its own
// page since AA-1335): the base currency, the booking validation, the refund approval limit and the exchange-rate mode
// (one PUT), and the owner's own rates of a day.
import { BookingMoneyForm } from "@/components/ledger/BookingMoneyForm";
import { FxRatesForm } from "@/components/ledger/FxRatesForm";
import { MoneySettingsPage, Section } from "@/components/settings/MoneySettingsPage";
import type { FxOverride, PaymentSettings } from "@/lib/ledger";

export const dynamic = "force-dynamic";

export default function CurrencySettingsPage() {
  return MoneySettingsPage({
    page: "currency",
    render: async ({ read, lang, locale }) => {
      const [settings, overrides] = await Promise.all([
        read<PaymentSettings>("settings/payments"),
        read<{ overrides: FxOverride[] }>("fx/overrides"),
      ]);
      return (
        <>
          <Section result={settings} title="payments.ledger" testId="payments-settings" lang={lang}>
            {(data) => <BookingMoneyForm settings={data} lang={lang} />}
          </Section>
          <Section result={overrides} title="payments.overrides" testId="payments-overrides" lang={lang}>
            {(data) => <FxRatesForm overrides={data.overrides} lang={lang} locale={locale} />}
          </Section>
        </>
      );
    },
  });
}
