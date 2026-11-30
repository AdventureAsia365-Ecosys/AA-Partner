// web/components/plan/PlanGraceBanner.tsx — AA-1189 D6: the amber banner on every CRM page while the agency's CRM plan
// has ended but its grace days still run (/crm/v1/me plan_lapse.state "grace", lib/planLapse.ts): the date the CRM
// closes and the renewal message (setting crm.plan.renew_message, in the person's language). Not dismissible: it goes
// when the plan is live again, and after the grace period every CRM page is the "plan ended" page instead. Kit tokens
// only, like the AI paused and mailbox banners. The owner gets a link to Settings > Add-ons to ask for the CRM again.
import Link from "next/link";
import { K } from "@/app/_kit";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang } from "@/lib/i18n";
import { CRM_ADD_ONS_PATH } from "@/lib/addOns";
import { planLapseOf, renewText } from "@/lib/planLapse";

/** Nothing unless /me says the plan is in its grace period. */
export function PlanGraceBanner({
  me,
  lang,
  locale,
  role,
}: {
  me: { plan_lapse?: unknown };
  lang: Lang;
  locale: DateLocale;
  role: string;
}) {
  const lapse = planLapseOf(me);
  if (lapse?.state !== "grace") return null;
  return (
    <div
      role="status"
      data-testid="plan-grace-banner"
      style={{
        display: "flex",
        gap: 10,
        alignItems: "center",
        flexWrap: "wrap",
        padding: "10px 14px",
        marginBottom: 12,
        borderRadius: 10,
        background: K.amberSoft,
        border: `1px solid ${K.amber}`,
        color: K.ink,
        fontSize: 13,
      }}
    >
      <span>
        {fmt(t(lang, "plan.grace"), { date: formatDate(lapse.grace_ends_at, locale) })} {renewText(lapse, lang)}
      </span>
      {role === "owner" && (
        <Link href={CRM_ADD_ONS_PATH} data-testid="plan-grace-renew" style={{ fontWeight: 600 }}>
          {t(lang, "plan.ended.renew")}
        </Link>
      )}
    </div>
  );
}
