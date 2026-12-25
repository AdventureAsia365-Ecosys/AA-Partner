// web/app/(crm)/settings/payments/page.tsx — AA-1335: Settings > Payments became four pages (lib/settingsNav.ts
// PAYMENTS_PAGES). The old address stays for bookmarks and the API's onboarding links ("payments", "card payments"),
// which are about how clients pay, so it opens that page.
import { redirect } from "next/navigation";
import { PAYMENTS_PAGES } from "@/lib/settingsNav";

export default function PaymentsSettingsPage(): never {
  redirect(PAYMENTS_PAGES.methods);
}
