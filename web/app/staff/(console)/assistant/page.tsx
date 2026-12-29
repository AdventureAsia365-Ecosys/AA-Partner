// web/app/staff/(console)/assistant/page.tsx — AA-704: the use of the agency assistant per agency, the month's spend
// against its cap and the last cleanup of old questions (API GET /crm/staff/v1/assistant/usage, group crm-ops). Read only;
// the API writes one `assistant_usage_list` event per agency listed (the agencies see "AA ops viewed ...").
import { ErrorState } from "@/app/_kit";
import { PageTitle } from "@/components/PageTitle";
import { AssistantUsageBoard } from "@/components/staff/AssistantUsageBoard";
import { t } from "@/lib/i18n";
import { staffCall } from "@/lib/staffApi";
import { usageBy, usageMonth, type AssistantUsage } from "@/lib/staffAssistant";
import { refusalKey } from "@/lib/staffConsole";
import { staffContext } from "@/lib/staffContext";

export const dynamic = "force-dynamic";

export default async function StaffAssistantPage({ searchParams }: {
  searchParams: Promise<{ month?: string | string[]; by?: string | string[] }>;
}) {
  const { month: rawMonth, by } = await searchParams;
  const { cfg, session, lang, locale } = await staffContext();
  if (!session || !session.groups.includes("crm-ops")) {
    return (
      <>
        <PageTitle title={t(lang, "staff.assistant.title")} />
        <ErrorState message={t(lang, "staff.noAccess")} />
      </>
    );
  }
  const month = usageMonth(rawMonth);
  const query = new URLSearchParams({ by: usageBy(by), ...(month ? { month } : {}) });
  const res = await staffCall<AssistantUsage>(cfg, session, "GET", "assistant/usage", { query });
  return (
    <>
      <PageTitle title={t(lang, "staff.assistant.title")} subtitle={t(lang, "staff.assistant.subtitle")} />
      {res.ok ? (
        <AssistantUsageBoard usage={res.data} currentMonth={new Date().toISOString().slice(0, 7)} lang={lang} locale={locale} />
      ) : (
        <ErrorState message={t(lang, res.status === 0 || res.status >= 500 ? "staff.error.api" : refusalKey(res.detail))} />
      )}
    </>
  );
}
