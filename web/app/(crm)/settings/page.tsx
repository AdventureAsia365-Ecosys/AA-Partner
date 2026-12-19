// web/app/(crm)/settings/page.tsx — Settings (A-18). AA-935: agency and role, language and dates (R32) with a
// live date reading; the other sections (team, channels, payments, forms, AI, data and privacy) arrive with their
// cards. AA-939: Team & roles (owner). AA-945: Mailbox and Saved replies. AA-964: AI assistant. AA-958: SMS and
// WhatsApp. AA-1036 (R3): Add-ons (owner; the CRM owner's add-on request); AA-1139: its Trip planner module (owner, agent). AA-1030: AA prices (owner, agent: /me
// permissions.aa_tariff_view; nothing shown to the assistant). AA-1066: Pricing (owner) under Payments.
// AA-1070 crm-35: Proposal lines (the inclusion library) under Payments. AA-1276: Your password (every role).
// AA-1240: an owner-only entry is a kit RoleGate need="see": the owner gets the link, every other role the one lock note.
// AA-1011 (S310): Your calendar (every role: the member's own Google / Microsoft 365 calendar).
// AA-1437: Plan and billing (owner): the one plan page of the agency app (lib/plan.ts; the studio's, else Add-ons).
import Link from "next/link";
import { DateInput } from "@/components/DateInput";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { Panel, PageTitle } from "@/components/PageTitle";
import { K, RoleGate, space, TYPE } from "@/app/_kit";
import { AA_TARIFF_PATH, seesAaTariff } from "@/lib/aaTariff";
import { CRM_ADD_ONS_PATH } from "@/lib/addOns";
import { CRM_CALENDAR_RETURN } from "@/lib/calendarSync";
import { TRIP_PLANNER_PATH } from "@/lib/tripPlannerModule";
import { INCLUSIONS_SETTINGS_PATH } from "@/lib/inclusions";
import { crmContext } from "@/lib/crmContext";
import { type Lang, t, type MessageKey } from "@/lib/i18n";
import type { Role } from "@/lib/nav";
import { agencyPlanHref } from "@/lib/planServer";
import { serverContext } from "@/lib/serverContext";

/** AA-1139: the Trip planner module (owner and agents see it; the owner changes it). */
function TripPlannerLink({ role, lang }: { role: Role; lang: Lang }) {
  if (role !== "owner" && role !== "agent") return null;
  return (
    <p style={{ margin: "8px 0 0" }}>
      <Link href={TRIP_PLANNER_PATH} style={{ fontSize: 13.5 }} data-testid="settings-trip-planner-link">
        {t(lang, "tp.manage")}
      </Link>
    </p>
  );
}

/** AA-1240: an owner-only entry of the hub: the link for the owner, the kit lock note (need="see") for every other role. */
function OwnerOnly({ owner, lang, testId, children }: { owner: boolean; lang: Lang; testId: string; children: React.ReactNode }) {
  return (
    <RoleGate need="see" allowed={owner} role={t(lang, "roleGate.agencyOwner")} testId={testId}>
      {children}
    </RoleGate>
  );
}

export default async function SettingsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { lang, locale } = ctx;
  const owner = ctx.role === "owner";
  const { session } = await serverContext();
  const planHref = owner ? await agencyPlanHref(ctx.cfg, session) : null;
  return (
    <div style={{ display: "grid", gap: 16, maxWidth: 820 }} data-testid="crm-settings">
      <PageTitle title={t(lang, "settings.title")} subtitle={t(lang, "settings.more")} />
      <Panel title={t(lang, "settings.agency")}>
        <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "6px 16px", margin: 0, fontSize: 13.5 }}>
          <dt style={{ color: K.muted }}>{t(lang, "settings.agency")}</dt>
          <dd style={{ margin: 0, color: K.ink, overflowWrap: "anywhere" }} data-testid="settings-agency-name">
            {ctx.me.display_name}
          </dd>
          <dt style={{ color: K.muted }}>{t(lang, "settings.role")}</dt>
          <dd style={{ margin: 0, color: K.ink }}>{t(lang, `role.${ctx.role}` as MessageKey)}</dd>
        </dl>
      </Panel>
      <Panel title={t(lang, "onb.settings.title")} testId="settings-onboarding">
        <p style={{ margin: "0 0 8px", fontSize: 13.5 }}>
          <Link href="/onboarding" data-testid="settings-onboarding-link">
            {t(lang, "onb.settings.checklist")}
          </Link>
        </p>
        <p style={{ margin: "0 0 8px", fontSize: 13.5 }}>
          <Link href="/settings/connections" data-testid="settings-connections-link">
            {t(lang, "onb.settings.connections")}
          </Link>
        </p>
        <OwnerOnly owner={owner} lang={lang} testId="settings-import-locked">
          <p style={{ margin: 0, fontSize: 13.5 }}>
            <Link href="/settings/import" data-testid="settings-import-link">
              {t(lang, "onb.settings.import")}
            </Link>
          </p>
        </OwnerOnly>
      </Panel>
      <Panel title={t(lang, "plan.page")} testId="settings-plan">
        <OwnerOnly owner={owner} lang={lang} testId="settings-plan-locked">
          <p style={{ margin: 0, marginBottom: space(1), fontSize: TYPE.small, color: K.muted }}>{t(lang, "plan.pageHint")}</p>
          {planHref && (
            <a href={planHref} style={{ fontSize: TYPE.small }} data-testid="settings-plan-link">
              {t(lang, "plan.page")}
            </a>
          )}
        </OwnerOnly>
      </Panel>
      <Panel title={t(lang, "team.title")} testId="settings-team">
        <OwnerOnly owner={owner} lang={lang} testId="settings-team-locked">
          <Link href="/settings/team" style={{ fontSize: 13.5 }} data-testid="settings-team-link">
            {t(lang, "settings.team")}
          </Link>
        </OwnerOnly>
      </Panel>
      {/* AA-1276: every member changes their own password (after confirming it's them with a fresh sign-in). */}
      <Panel title={t(lang, "password.title")} testId="settings-password-panel">
        <Link href="/settings/password" style={{ fontSize: TYPE.small }} data-testid="settings-password-link">
          {t(lang, "password.link")}
        </Link>
      </Panel>
      {/* AA-1011 (S310): every member connects their own Google / Microsoft 365 calendar (a CRM-only member has no
          studio, where the card first lived). */}
      <Panel title={t(lang, "calSync.title")} testId="settings-calendar-panel">
        <Link href={CRM_CALENDAR_RETURN} style={{ fontSize: TYPE.small }} data-testid="settings-calendar-link">
          {t(lang, "calSync.link")}
        </Link>
      </Panel>
      <Panel title={t(lang, "mail.title")} testId="settings-mailbox">
        <p style={{ margin: "0 0 8px", fontSize: 13 }}>
          <Link href="/settings/mailbox" data-testid="settings-mailbox-link">
            {t(lang, "mail.link")}
          </Link>
        </p>
        <Link href="/settings/saved-replies" style={{ fontSize: 13.5 }} data-testid="settings-replies-link">
          {t(lang, "replies.link")}
        </Link>
        <p style={{ margin: "8px 0 0", fontSize: 13.5 }}>
          <Link href="/settings/templates" data-testid="settings-templates-link">
            {t(lang, "templates.link")}
          </Link>
        </p>
        <p style={{ margin: "8px 0 0", fontSize: 13.5 }}>
          <Link href="/settings/channels" data-testid="settings-channels-link">
            {t(lang, "msg.link")}
          </Link>
        </p>
      </Panel>
      <Panel title={t(lang, "forms.title")} testId="settings-forms">
        <Link href="/settings/forms" style={{ fontSize: 13.5 }} data-testid="settings-forms-link">
          {t(lang, "settings.forms")}
        </Link>
      </Panel>
      <Panel title={t(lang, "agreements.title")} testId="settings-agreements">
        <Link href="/settings/agreements" style={{ fontSize: 13.5 }} data-testid="settings-agreements-link">
          {t(lang, "agreements.link")}
        </Link>
      </Panel>
      <Panel title={t(lang, "payments.title")} testId="settings-payments">
        {/* AA-1066: age bands, the discount limit and the retail price rules (owner), with the payment settings (owner). */}
        <OwnerOnly owner={owner} lang={lang} testId="settings-payments-locked">
          <Link href="/settings/payments" style={{ fontSize: 13.5 }} data-testid="settings-payments-link">
            {t(lang, "payments.link")}
          </Link>
          <p style={{ margin: "8px 0 0", fontSize: 13.5 }}>
            <Link href="/settings/pricing" data-testid="settings-pricing-link">
              {t(lang, "pricingSettings.link")}
            </Link>
          </p>
        </OwnerOnly>
        {/* AA-1067: the traveller cancellation policy (every role reads it; the owner changes it). */}
        <p style={{ margin: "8px 0 0", fontSize: 13.5 }}>
          <Link href="/settings/cancellation" data-testid="settings-cancellation-link">
            {t(lang, "policy.title")}
          </Link>
        </p>
        {/* AA-1070 crm-35: the standard "Included" / "Not included" lines of proposals (owner and agents change them). */}
        <p style={{ margin: "8px 0 0", fontSize: 13.5 }}>
          <Link href={INCLUSIONS_SETTINGS_PATH} data-testid="settings-inclusions-link">
            {t(lang, "settings.inclusions")}
          </Link>
        </p>
      </Panel>
      {/* AA-960: the agency's trip and client tags (every role reads; the owner renames, archives, deletes). */}
      <Panel title={t(lang, "tag.settings.title")} testId="settings-tags">
        <p style={{ margin: "0 0 8px", fontSize: 13, color: K.muted }}>{t(lang, "tag.settings.help")}</p>
        <Link href="/settings/tags" style={{ fontSize: 13.5 }} data-testid="settings-tags-link">
          {t(lang, "tag.settings.link")}
        </Link>
      </Panel>
      {/* AA-1070: the passport rule and the agency's visa guidance (every role reads; the owner changes them). */}
      <Panel title={t(lang, "travel.settings.title")} testId="settings-travel">
        <p style={{ margin: "0 0 8px", fontSize: 13, color: K.muted }}>{t(lang, "travel.settings.help")}</p>
        <Link href="/settings/travel" style={{ fontSize: 13.5 }} data-testid="settings-travel-link">
          {t(lang, "travel.settings.link")}
        </Link>
      </Panel>
      {seesAaTariff(ctx.me) && (
        <Panel title={t(lang, "tariff.title")} testId="settings-aa-tariff">
          <p style={{ margin: "0 0 8px", fontSize: 13, color: K.muted }}>{t(lang, "tariff.settings.help")}</p>
          <Link href={AA_TARIFF_PATH} style={{ fontSize: 13.5 }} data-testid="settings-aa-tariff-link">
            {t(lang, "tariff.link")}
          </Link>
        </Panel>
      )}
      <Panel title={t(lang, "addons.title")} testId="settings-add-ons">
        <OwnerOnly owner={owner} lang={lang} testId="settings-add-ons-locked">
          <Link href={CRM_ADD_ONS_PATH} style={{ fontSize: 13.5 }} data-testid="settings-add-ons-link">
            {t(lang, "addons.link")}
          </Link>
        </OwnerOnly>
        <TripPlannerLink role={ctx.role} lang={lang} />
      </Panel>
      <Panel title={t(lang, "ai.title")} testId="settings-ai">
        <Link href="/settings/ai" style={{ fontSize: 13.5 }} data-testid="settings-ai-link">
          {t(lang, "ai.link")}
        </Link>
      </Panel>
      <Panel title={t(lang, "settings.privacy")} testId="settings-privacy">
        <p style={{ margin: "0 0 8px", fontSize: 13 }}>
          <Link href="/settings/data" data-testid="settings-data-link">
            {t(lang, "data.link")}
          </Link>
        </p>
        <p style={{ margin: "0 0 8px", fontSize: 13, color: K.muted }}>{t(lang, "settings.accessLogHelp")}</p>
        <OwnerOnly owner={owner} lang={lang} testId="settings-access-log-locked">
          <Link href="/settings/access-log" style={{ fontSize: 13.5 }} data-testid="settings-access-log-link">
            {t(lang, "settings.accessLog")}
          </Link>
        </OwnerOnly>
      </Panel>
      <Panel title={t(lang, "settings.language")} testId="settings-language">
        <p style={{ margin: "0 0 12px", fontSize: 13, color: K.muted }}>{t(lang, "settings.languageHelp")}</p>
        <LocaleSwitch locale={locale} label={t(lang, "settings.language")} example={t(lang, "shell.dateExample")} next="/settings" saveLabel={t(lang, "settings.save")} />
        <div style={{ marginTop: 18 }}>
          <DateInput
            locale={locale}
            name="sample_date"
            label={t(lang, "settings.tryDate")}
            help={t(lang, "settings.tryDateHelp")}
            readAs={t(lang, "settings.readAs")}
            invalid={t(lang, "settings.invalidDate")}
          />
        </div>
      </Panel>
    </div>
  );
}
