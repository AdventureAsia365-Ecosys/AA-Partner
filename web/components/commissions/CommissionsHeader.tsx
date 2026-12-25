// web/components/commissions/CommissionsHeader.tsx — AA-1334: one header for the two commission lists, as two link tabs:
// what suppliers owe the agency (/commissions) and what the agency owes its partners (/partners). Both addresses, menu
// entries and role tabs stay; a member who may open only one of them (an assistant: Partners) sees no tabs, just its title.
import { Tabs, SPACE } from "@/app/_kit";
import { PageTitle } from "@/components/PageTitle";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import { hrefVisible, type Role, tabsOf } from "@/lib/nav";

const TABS = [
  { key: "commissions", href: "/commissions", label: "money.commissions.tab.suppliers", title: "commissions.title", subtitle: "commissions.subtitle" },
  { key: "partners", href: "/partners", label: "money.commissions.tab.partners", title: "partners.title", subtitle: "partners.subtitle" },
] as const satisfies readonly { key: string; href: string; label: MessageKey; title: MessageKey; subtitle: MessageKey }[];

export function CommissionsHeader({ active, ctx, lang }: { active: "commissions" | "partners"; ctx: { role: Role; me: { tabs?: unknown } }; lang: Lang }) {
  const open = TABS.filter((x) => hrefVisible(x.href, ctx.role, tabsOf(ctx.me)));
  const here = TABS.find((x) => x.key === active)!;
  const both = open.length > 1;
  return (
    <div data-testid="commissions-header" style={{ display: "grid", gap: SPACE.xs, minWidth: 0 }}>
      <PageTitle title={t(lang, both ? "money.commissions.title" : here.title)} subtitle={t(lang, here.subtitle)} />
      {both && (
        <Tabs
          variant="links"
          testId="commissions-sections"
          ariaLabel={t(lang, "money.commissions.title")}
          active={active}
          tabs={open.map((x) => ({ key: x.key, label: t(lang, x.label), href: x.href }))}
        />
      )}
    </div>
  );
}
