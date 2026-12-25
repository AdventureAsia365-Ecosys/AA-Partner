// web/app/(crm)/settings/payments/invoices/page.tsx — Settings > Invoices and payment schedule (CRM-23 slice 2,
// AA-1067; its own page since AA-1335): prefix, tax, due days and service fees, and the schedule a new proposal starts
// with.
import { InvoiceSettingsForm } from "@/components/invoices/InvoiceSettingsForm";
import { MoneySettingsPage, Section } from "@/components/settings/MoneySettingsPage";
import { ScheduleTemplateForm } from "@/components/settings/ScheduleTemplateForm";
import type { InvoiceSettings } from "@/lib/invoices";
import type { ScheduleSettings } from "@/lib/retailPayments";

export const dynamic = "force-dynamic";

export default function InvoiceSettingsPage() {
  return MoneySettingsPage({
    page: "invoices",
    render: async ({ read, lang }) => {
      const [invoices, schedule] = await Promise.all([read<InvoiceSettings>("settings/invoices"), read<ScheduleSettings>("settings/payment-schedule")]);
      return (
        <>
          <Section result={invoices} title="invoice.settings.title" testId="invoice-settings" lang={lang}>
            {(data) => <InvoiceSettingsForm settings={data} lang={lang} />}
          </Section>
          <Section result={schedule} title="schedule.settings.title" testId="schedule-template" lang={lang}>
            {(data) => <ScheduleTemplateForm view={data} lang={lang} />}
          </Section>
        </>
      );
    },
  });
}
