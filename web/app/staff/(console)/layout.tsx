// web/app/staff/(console)/layout.tsx — every AA staff console page (AA-1019, S-02 / S-04): the STAFF session (the proxy
// already sent a page without a valid staff token through /staff/auth/refresh; this is the second line) and the staff
// shell. The agency session is never read here.
// AA-1246: the console sits inside the kit I18nProvider (StudioLang, as app/(crm)/layout.tsx does), so kit core text
// ("opens in a new tab", "Not set") follows the staff member's language.
// AA-1390: StaffPeers holds the one read of what waits in CIS and Booking, shared by Today and the Apps menu.
import { redirect } from "next/navigation";
import { StaffShell } from "@/app/_kit/local/StaffShell";
import { StudioLang as AppLang } from "@/app/_kit/local/studio/StudioLang";
import { StaffAppsMenu } from "@/components/staff/StaffAppsMenu";
import { StaffPeers } from "@/components/staff/StaffPeers";
import { dictionary } from "@/lib/i18n";
import { staffContext } from "@/lib/staffContext";
import { staffAccessValid } from "@/lib/staffSession";

export const dynamic = "force-dynamic";

export default async function StaffConsoleLayout({ children }: { children: React.ReactNode }) {
  const ctx = await staffContext();
  if (!ctx.cfg.staffAuthConfigured) redirect("/staff/signed-out?reason=unavailable");
  if (!staffAccessValid(ctx.session)) redirect(`/staff/auth/refresh?next=${encodeURIComponent(ctx.path)}`);
  return (
    <AppLang lang={ctx.lang} locale={ctx.locale}>
      <StaffPeers hosts={ctx.cfg.staffPeerHosts}>
        <StaffShell
          dict={dictionary(ctx.lang)}
          groups={ctx.session.groups}
          locale={ctx.locale}
          environment={ctx.cfg.environment}
          appsMenu={<StaffAppsMenu lang={ctx.lang} />}
        >
          {children}
        </StaffShell>
      </StaffPeers>
    </AppLang>
  );
}
