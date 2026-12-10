// web/app/(crm)/settings/password/page.tsx — Settings > Your password (AA-1276, root ADR 0006f). Every role changes
// their own password here, after confirming it's them with a fresh sign-in (lib/passwordStepUp.ts). The form talks to
// /auth/password/* only; the step-up tokens never reach this page. AA-1397: the same confirmation also lets the
// member replace their authenticator app (components/settings/AuthenticatorResetPanel.tsx).
import Link from "next/link";
import { space, TYPE } from "@/app/_kit";
import { PageTitle } from "@/components/PageTitle";
import { AuthenticatorResetPanel } from "@/components/settings/AuthenticatorResetPanel";
import { PasswordChangeForm } from "@/components/settings/PasswordChangeForm";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import { POOL_MIN_LENGTH } from "@/lib/passwordChange";

export const dynamic = "force-dynamic";

export default async function PasswordPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const query = await searchParams;
  return (
    <div data-testid="crm-password" style={{ display: "grid", gap: space(3), maxWidth: 820 }}>
      <Link href="/settings" style={{ fontSize: TYPE.small }}>
        ← {t(ctx.lang, "settings.title")}
      </Link>
      <PageTitle title={t(ctx.lang, "password.title")} />
      <PasswordChangeForm lang={ctx.lang} minLength={POOL_MIN_LENGTH} confirmFailed={query.confirm === "failed"} />
      <AuthenticatorResetPanel lang={ctx.lang} />
    </div>
  );
}
