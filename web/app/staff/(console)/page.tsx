// web/app/staff/(console)/page.tsx — /staff: Today, what waits on this staff member over every agency (AA-1340; before
// it, a redirect to the first section of their groups, AA-1019). The rows are read in the browser
// (components/staff/StaffToday.tsx), so the page itself reads no agency.
import { ErrorState } from "@/app/_kit";
import { PageTitle } from "@/components/PageTitle";
import { StaffToday } from "@/components/staff/StaffToday";
import { t } from "@/lib/i18n";
import { staffContext } from "@/lib/staffContext";

export const dynamic = "force-dynamic";

export default async function StaffTodayPage() {
  const { session, lang, locale } = await staffContext();
  return (
    <>
      <PageTitle title={t(lang, "staff.today.title")} subtitle={t(lang, "staff.today.subtitle")} />
      {session ? <StaffToday groups={session.groups} lang={lang} locale={locale} /> : <ErrorState message={t(lang, "staff.noAccess")} />}
    </>
  );
}
