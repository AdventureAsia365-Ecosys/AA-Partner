// web/app/(crm)/settings/payments/methods/page.tsx — Settings > How clients pay (CRM-23 slice 3, AA-1072; its own page
// since AA-1335): the agency's manual method, its own online gateway (VNPay) and the "Book now" switch.
import { PaymentMethodsForm } from "@/components/invoices/PaymentMethodsForm";
import { MoneySettingsPage, Section } from "@/components/settings/MoneySettingsPage";
import { OnlineBookingForm, type OnlineBookingView } from "@/components/settings/OnlineBookingForm";
import { OnlinePaymentForm, type GatewayStatus } from "@/components/settings/OnlinePaymentForm";
import type { PaymentMethodsView } from "@/lib/invoices";

export const dynamic = "force-dynamic";

export default function PaymentMethodsSettingsPage() {
  return MoneySettingsPage({
    page: "methods",
    render: async ({ read, cfg, lang }) => {
      const [methods, gateway, booking] = await Promise.all([
        read<PaymentMethodsView>("settings/payment-methods"),
        read<GatewayStatus>("settings/payment-methods/vn-gateway"),
        read<OnlineBookingView>("settings/online-booking"),
      ]);
      const stubAllowed = ["dev", "test", "local"].includes(cfg.environment);
      return (
        <>
          <Section result={methods} title="methods.title" testId="payment-methods" lang={lang}>
            {(data) => <PaymentMethodsForm view={data} lang={lang} />}
          </Section>
          <Section result={gateway} title="gateway.title" testId="online-payment" lang={lang}>
            {(data) => <OnlinePaymentForm status={data} lang={lang} stubAllowed={stubAllowed} />}
          </Section>
          <Section result={booking} title="onlineBooking.title" testId="online-booking" lang={lang}>
            {(data) => <OnlineBookingForm view={data} lang={lang} />}
          </Section>
        </>
      );
    },
  });
}
