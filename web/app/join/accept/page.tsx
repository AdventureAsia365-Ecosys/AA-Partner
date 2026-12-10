// web/app/join/accept/page.tsx — after sign-in, accept the invitation (AA-939). Needs a session (the proxy sends a
// visitor without one to sign-in). The form POSTs /join/confirm, which binds the membership to this account. EN/VI.
// AA-1397: names the agency and the role from the claim answer while it is still in the browser.
import Link from "next/link";
import { cookies } from "next/headers";
import { CenteredCard, linkButton } from "@/components/CenteredCard";
import { K, Button, TEXT } from "@/app/_kit";
import type { WebConfig } from "@/lib/config";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { inviteCookieNames, joinError, openInvite, shownAnswer } from "@/lib/invite";
import { contentStudioHref } from "@/lib/nav";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function JoinAcceptPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; studio?: string }>;
}) {
  const { error, studio } = await searchParams;
  const { lang, cfg } = await serverContext();
  // AA-979 P2b: after a Content studio invitation was accepted (/join/confirm).
  if (studio === "activated" || studio === "accepted") return <StudioAccepted lang={lang} cfg={cfg} activated={studio === "activated"} />;
  const jar = await cookies();
  const token = cfg.authConfigured ? openInvite(cfg, jar.get(inviteCookieNames(cfg).token)?.value) : null;
  const problem = error ? joinError(error) : !token ? "no_invitation" : null;
  // AA-1397: name the agency and the role while the claim answer of this invitation is still in the browser (15 min).
  const named = token ? acceptAs(lang, cfg, jar, token) : null;
  return (
    <CenteredCard testId="crm-join-accept">
      <div style={{ display: "grid", gap: 14, justifyItems: "start" }}>
        <h1 style={{ margin: 0, fontSize: 18, color: K.ink }}>{t(lang, "join.acceptTitle")}</h1>
        {problem ? (
          <>
            <p role="alert" style={{ margin: 0, fontSize: 13.5, color: K.danger }} data-testid="join-error">
              {t(lang, `join.error.${problem}` as MessageKey)}
            </p>
            <Link href="/" style={{ fontSize: 13 }}>
              {t(lang, "join.toApp")}
            </Link>
          </>
        ) : (
          <form method="post" action="/join/confirm" style={{ display: "grid", gap: 10 }}>
            <p style={{ margin: 0, fontSize: 13.5, color: K.muted }}>{t(lang, "join.acceptHelp")}</p>
            {named ? (
              <p style={{ margin: 0, ...TEXT.body, color: K.ink, fontWeight: 600 }} data-testid="join-accept-as">
                {named}
              </p>
            ) : null}
            <Button type="submit" variant="primary" testId="join-accept">
              {t(lang, "join.accept")}
            </Button>
          </form>
        )}
      </div>
    </CenteredCard>
  );
}

/** "You join <agency> as <role>" from the claim answer of this invitation, or null once it is gone. */
function acceptAs(lang: Lang, cfg: WebConfig, jar: Parameters<typeof shownAnswer>[1], token: string): string | null {
  const claim = shownAnswer(cfg, jar, token);
  if (!claim?.agency || !claim.role) return null;
  return fmt(t(lang, "join.acceptAs"), { agency: claim.agency, role: t(lang, `role.${claim.role}` as MessageKey) });
}

/** AA-979 P2b: a Content studio invitation was accepted (activated, or waiting for AA). */
function StudioAccepted({ lang, cfg, activated }: { lang: Lang; cfg: WebConfig; activated: boolean }) {
  const href = contentStudioHref(cfg.contentStudioUrl, cfg.publicOrigin) ?? "/";
  return (
    <CenteredCard testId="crm-join-studio">
      <div style={{ display: "grid", gap: 14, justifyItems: "start" }}>
        <h1 style={{ margin: 0, fontSize: 18, color: K.ink }}>{t(lang, "join.acceptTitle")}</h1>
        <p role="status" style={{ margin: 0, fontSize: 13.5, color: K.muted }} data-testid="join-studio-status">
          {t(lang, activated ? "join.studioReady" : "join.studioPending")}
        </p>
        <a href={href} style={linkButton} data-testid="join-to-studio">
          {t(lang, "join.toStudio")}
        </a>
      </div>
    </CenteredCard>
  );
}
