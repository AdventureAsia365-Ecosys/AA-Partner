// web/app/join/invite/page.tsx — public: the invitation landing (AA-939, card CRM-11 "invite -> active < 5 min").
// Before the claim: "Open invitation" (POST /join/claim). After it: the address to sign in with and, for a new
// account, the one-time temporary password (from the sealed claim cookie, lib/invite.ts), then "Continue to sign in"
// -> managed login (own password + authenticator app) -> /join/accept. EN/VI.
// AA-1397: after the claim the page names the agency and the role and words the case that is true (new account,
// existing account, opened before and set up, opened before and never set up), with "Forgot your password?" (managed
// login's reset page) and what to do about a lost authenticator app wherever the person signs in with their own password.
// AA-1399: before the claim the page already names the agency and the role (the API's read-only preview: nothing is
// claimed by looking), and a used or expired invitation says so before "Open invitation".
import { cookies, headers } from "next/headers";
import { CenteredCard, linkButton } from "@/components/CenteredCard";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { SubmitOnceForm } from "@/components/SubmitOnceForm";
import { K, mono, SPACE, TEXT } from "@/app/_kit";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  claimHelp, FORGOT_PASSWORD_HREF, invitedLine, inviteCookieNames, joinError, openInvite, previewInvitation, shownAnswer,
  type ClaimHelp, type ClaimResult,
} from "@/lib/invite";
import type { WebConfig } from "@/lib/config";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

const code: React.CSSProperties = {
  fontFamily: mono,
  fontSize: 15,
  padding: "8px 10px",
  borderRadius: 8,
  border: `1px solid ${K.line2}`,
  background: K.bg,
  color: K.ink,
  overflowWrap: "anywhere",
  userSelect: "all",
};

const HELP_KEY: Record<Exclude<ClaimHelp, "temporary">, MessageKey> = {
  existing: "join.existingHelp",
  claimedSetUp: "join.alreadyClaimedSetUp",
  claimedNotSetUp: "join.alreadyClaimedNotSetUp",
  claimedUnknown: "join.alreadyClaimedHelp",
};

export default async function JoinInvitePage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const { lang, locale, cfg } = await serverContext();
  const { problem, claim, invited } = await invitationState(cfg, lang, error);
  return (
    <CenteredCard testId="crm-join-invite">
      <div style={{ display: "grid", gap: 14, justifyItems: "start" }}>
        <h1 style={{ margin: 0, fontSize: 18, color: K.ink }}>{t(lang, "join.title")}</h1>
        {problem ? (
          <p role="alert" style={{ margin: 0, fontSize: 13.5, color: K.danger }} data-testid="join-error">
            {t(lang, `join.error.${problem}` as MessageKey)}
          </p>
        ) : claim ? (
          <ClaimedPanel lang={lang} claim={claim} />
        ) : (
          <OpenPanel lang={lang} invited={invited} />
        )}
        <LocaleSwitch locale={locale} label={t(lang, "shell.language")} example={t(lang, "shell.dateExample")} next="/join/invite" />
      </div>
    </CenteredCard>
  );
}

/** What the page shows: the problem (error, no invitation, AA-1399: used or expired), this invitation's claim answer,
 *  and (AA-1399) before the claim the "{agency} invites you to join as {role}" line of the read-only preview. */
async function invitationState(cfg: WebConfig, lang: Lang, error: string | undefined) {
  const { token, claim } = await invitationCookies(cfg);
  // AA-1399: read only, and only while nothing is shown yet (no error, no claim answer).
  const viewer = (await headers()).get("cloudfront-viewer-address");
  const preview = token && !error && !claim ? await previewInvitation(cfg, token, fetch, viewer) : null;
  const closed = preview && !preview.ok ? preview.detail : null;
  const problem = error ? joinError(error) : !token ? "no_invitation" : closed;
  return { problem, claim, invited: preview?.ok ? invitedLine(lang, preview) : null };
}

/** The invitation token of this browser and, only for THIS invitation, its claim answer (S263: a stale cookie of an
 *  earlier link showed another address). Nothing when sign-in is not configured. */
async function invitationCookies(cfg: WebConfig) {
  if (!cfg.authConfigured) return { token: null, claim: null };
  const jar = await cookies();
  const token = openInvite(cfg, jar.get(inviteCookieNames(cfg).token)?.value);
  return { token, claim: shownAnswer(cfg, jar, token) };
}

/** Before the claim: AA-1399 who invites the person (when known), then "Open invitation" (posts the claim once). */
function OpenPanel({ lang, invited }: { lang: Lang; invited: string | null }) {
  return (
    <SubmitOnceForm action="/join/claim" label={t(lang, "join.open")} pendingLabel={t(lang, "join.opening")} testId="join-open">
      {invited ? (
        <p style={{ margin: 0, ...TEXT.body, color: K.ink, fontWeight: 600 }} data-testid="join-invited-as">
          {invited}
        </p>
      ) : null}
      <p style={{ margin: 0, fontSize: 13.5, color: K.muted }}>{t(lang, "join.openHelp")}</p>
    </SubmitOnceForm>
  );
}

/** After the claim: who invites the person, the address, then the one-time password or the case that is true. */
function ClaimedPanel({ lang, claim }: { lang: Lang; claim: ClaimResult }) {
  const help = claimHelp(claim);
  // The person signs in with their own password: offer the reset and say what to do about a lost authenticator.
  const ownPassword = help === "existing" || help === "claimedSetUp" || help === "claimedUnknown";
  const invited = invitedLine(lang, claim);
  return (
    <div style={{ display: "grid", gap: 10, width: "100%" }} data-testid="join-claimed">
      {invited ? (
        <p style={{ margin: 0, ...TEXT.body, color: K.ink, fontWeight: 600 }} data-testid="join-invited-as">
          {invited}
        </p>
      ) : null}
      <p style={{ margin: 0, fontSize: 13.5, color: K.ink }}>{t(lang, "join.signInAs")}</p>
      <div style={code} data-testid="join-email">
        {claim.email}
      </div>
      {claim.temporaryPassword ? (
        <>
          <p style={{ margin: 0, fontSize: 13.5, color: K.ink }}>{t(lang, "join.temporaryPassword")}</p>
          <div style={code} data-testid="join-temporary-password">
            {claim.temporaryPassword}
          </div>
          <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{t(lang, "join.temporaryHelp")}</p>
        </>
      ) : (
        <p style={{ margin: 0, ...TEXT.caption, color: K.muted }} data-testid={`join-help-${help}`}>
          {t(lang, HELP_KEY[help as Exclude<ClaimHelp, "temporary">])}
        </p>
      )}
      {ownPassword ? <RecoveryLinks lang={lang} /> : null}
      <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{t(lang, "join.mfaHelp")}</p>
      <a href={`/auth/sign-in?next=${encodeURIComponent("/join/accept")}`} style={linkButton} data-testid="join-sign-in">
        {t(lang, "join.continue")}
      </a>
    </div>
  );
}

/** "Forgot your password?" (managed login's reset page) and what to do about a lost authenticator app. */
function RecoveryLinks({ lang }: { lang: Lang }) {
  return (
    <div style={{ display: "grid", gap: SPACE.xs }} data-testid="join-recovery">
      <a href={FORGOT_PASSWORD_HREF} style={{ ...TEXT.small, color: K.ink }} data-testid="join-forgot-password">
        {t(lang, "join.forgotPassword")}
      </a>
      <p style={{ margin: 0, ...TEXT.caption, color: K.muted }}>{t(lang, "join.forgotPasswordHelp")}</p>
      <p style={{ margin: 0, ...TEXT.caption, color: K.muted }}>{t(lang, "join.lostAuthenticator")}</p>
    </div>
  );
}
