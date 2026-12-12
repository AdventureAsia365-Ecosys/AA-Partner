// web/app/auth/forgot/page.tsx — public: the CRM web's own "Forgot password" page (AA-1276 slice 2, root ADR 0006f
// amendment A2, setting WEB_OWN_PASSWORD_RESET). E-mail -> code -> new password twice (strength meter; common passwords
// refused by the server) -> "Sign in" (`?next=` is where the sign-in returns, safeNext). With the setting off (or no
// Cognito Region) it sends the browser to managed login's reset page instead (/auth/sign-in?forgot=1), as before. EN/VI.
import { redirect } from "next/navigation";
import { CenteredCard, SIGN_IN_PATH } from "@/components/CenteredCard";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { PasswordResetForm } from "@/components/PasswordResetForm";
import { K, TYPE, space } from "@/app/_kit";
import { ownPasswordResetEnabled } from "@/lib/config";
import { safeNext } from "@/lib/hosts";
import { t } from "@/lib/i18n";
import { POOL_MIN_LENGTH } from "@/lib/passwordChange";
import { forgotPasswordHref, RESET_PAGE_PATH } from "@/lib/resetLink";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next: rawNext } = await searchParams;
  const next = safeNext(rawNext);
  const { lang, locale, cfg } = await serverContext();
  if (!cfg.authConfigured) redirect("/signed-out?reason=unavailable");
  if (!ownPasswordResetEnabled(cfg)) redirect(forgotPasswordHref(false, next));
  const here = `${RESET_PAGE_PATH}?next=${encodeURIComponent(next)}`;
  return (
    <CenteredCard testId="crm-password-reset">
      <div style={{ display: "grid", gap: space(3), justifyItems: "start" }}>
        <h1 style={{ margin: 0, fontSize: TYPE.h3, color: K.ink }}>{t(lang, "reset.title")}</h1>
        <PasswordResetForm lang={lang} minLength={POOL_MIN_LENGTH} signInHref={`${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`} />
        <LocaleSwitch locale={locale} label={t(lang, "shell.language")} example={t(lang, "shell.dateExample")} next={here} />
      </div>
    </CenteredCard>
  );
}
