// web/components/settings/MoneySettingsPage.tsx — AA-1335: the frame of the four pages Settings > Payments became
// (currency and rates, how clients pay, invoices, markup and rounding). Owner only: another role sees the kit lock note
// (AA-1240) and the page calls no API. `load` reads only what the page shows; a section whose read failed says so under
// its own title (Section below, AA-1096 S280).
import { ErrorState, RoleLockNote } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { crmCall, type ApiResult } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import type { WebConfig } from "@/lib/config";
import type { DateLocale } from "@/lib/dates";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import { serverContext } from "@/lib/serverContext";

export interface MoneyPageContext {
  /** One read of the CRM API ("settings/payments"). */
  read: <T>(path: string) => Promise<ApiResult<T>>;
  cfg: WebConfig;
  lang: Lang;
  locale: DateLocale;
}

export type MoneyPageKey = "currency" | "methods" | "invoices" | "prices";

export async function MoneySettingsPage({ page, render }: { page: MoneyPageKey; render: (ctx: MoneyPageContext) => Promise<React.ReactNode> }) {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { cfg, lang, locale } = ctx;
  const head = {
    testId: `crm-settings-${page}`,
    title: t(lang, `moneySettings.${page}.title`),
    subtitle: t(lang, `moneySettings.${page}.subtitle`),
  };
  if (ctx.role !== "owner") {
    return (
      <SettingsPage {...head}>
        <RoleLockNote need="see" role={t(lang, "roleGate.agencyOwner")} testId={`${page}-owner-only`} />
      </SettingsPage>
    );
  }
  const { session } = await serverContext();
  if (!session) return null;
  return <SettingsPage {...head}>{await render({ read: (path) => crmCall(cfg, session, "GET", path), cfg, lang, locale })}</SettingsPage>;
}

/** One section: drawn with its data, or its own title and "could not be loaded" when its read failed. */
export function Section<T>({ result, title, testId, lang, children }: {
  result: ApiResult<T>;
  title: MessageKey;
  testId: string;
  lang: Lang;
  children: (data: T) => React.ReactNode;
}) {
  if (result.ok) return <>{children(result.data)}</>;
  return (
    <Panel title={t(lang, title)} testId={`${testId}-unavailable`}>
      <ErrorState message={t(lang, "payments.unavailable")} />
    </Panel>
  );
}
