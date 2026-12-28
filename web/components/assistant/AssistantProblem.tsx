"use client";
// web/components/assistant/AssistantProblem.tsx
// AA-704 — why there is no answer, in words and with a next step. The API's code is never shown.
import type { ReactNode } from "react";
import { Button, Callout, SPACE, useT } from "@/app/_kit";
import { ASSISTANT_MESSAGES, type AssistantText } from "@/lib/i18nAssistant";
import { PageLink, type LinkPlace } from "./PageLink";
import type { PanelProblem } from "./useAssistant";

const QUIET: ReadonlySet<PanelProblem> = new Set(["busy", "dayCap", "monthCap", "aiBudget", "aiToday", "aiOff"]);
/** Nobody in the agency can lift it now: Help still answers. */
const CAPS: ReadonlySet<PanelProblem> = new Set(["dayCap", "monthCap", "aiToday"]);
/** The words of the owner's link to the AI settings. */
const OWNER_LINK: Partial<Record<PanelProblem, AssistantText>> = { monthCap: "ownerBudget", aiBudget: "ownerBudget", aiOff: "ownerAiOff" };

interface ProblemProps {
  problem: PanelProblem;
  owner: boolean;
  place: LinkPlace;
  onRetry: () => void;
}

export function AssistantProblem(props: ProblemProps) {
  const t = useT(ASSISTANT_MESSAGES);
  const { problem } = props;
  const quiet = QUIET.has(problem);
  return (
    <Callout tone={quiet ? "info" : "warning"} role={quiet ? "status" : "alert"} testId={`assistant-problem-${problem}`}>
      <div style={{ display: "grid", gap: SPACE.sm, justifyItems: "start" }}>
        <span>{t(`problem.${problem}`)}</span>
        <NextStep {...props} />
      </div>
    </Callout>
  );
}

/** Nothing for "busy" and "tooLong": the words say it (wait, or shorten the text in the box). */
function NextStep({ problem, owner, place, onRetry }: ProblemProps): ReactNode {
  const t = useT(ASSISTANT_MESSAGES);
  if (problem === "agencyChanged") {
    return <Button size="sm" testId="assistant-reload" onClick={() => window.location.reload()}>{t("reload")}</Button>;
  }
  if (problem === "signedOut") return <SignIn words={t("signIn")} />;
  if (problem === "error") return <Button size="sm" testId="assistant-try-again" onClick={onRetry}>{t("tryAgain")}</Button>;
  return (
    <>
      {CAPS.has(problem) && <PageLink href="/help" place={place} testId="assistant-help">{t("openHelp")}</PageLink>}
      <AiSettings problem={problem} owner={owner} place={place} />
    </>
  );
}

/** The owner gets the link; another member is told whom to ask, unless Help is already the next step. */
function AiSettings({ problem, owner, place }: Omit<ProblemProps, "onRetry">) {
  const t = useT(ASSISTANT_MESSAGES);
  const words = OWNER_LINK[problem];
  if (!words) return null;
  if (owner) return <PageLink href="/settings/ai" place={place} testId="assistant-ai-settings">{t(words)}</PageLink>;
  return CAPS.has(problem) ? null : <span>{t("askOwner")}</span>;
}

/** In a new tab, so the text in the box survives; the session is shared, so sending again works afterwards. */
function SignIn({ words }: { words: string }) {
  const next = encodeURIComponent(window.location.pathname + window.location.search);
  return (
    <a href={`/auth/sign-in?next=${next}`} target="_blank" rel="noopener" data-testid="assistant-sign-in" style={{ fontWeight: 600 }}>
      {words}
    </a>
  );
}
