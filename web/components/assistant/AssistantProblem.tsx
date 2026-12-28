"use client";
// web/components/assistant/AssistantProblem.tsx
// AA-704 — why there is no answer, in words and with a next step. The API's code is never shown.
import type { ReactNode } from "react";
import { Button, Callout, SPACE, useT } from "@/app/_kit";
import { ASSISTANT_MESSAGES } from "@/lib/i18nAssistant";
import { PageLink, type LinkPlace } from "./PageLink";
import type { PanelProblem } from "./useAssistant";

const QUIET: ReadonlySet<PanelProblem> = new Set(["busy", "dayCap", "monthCap", "aiBudget", "aiOff"]);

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

function NextStep({ problem, owner, place, onRetry }: ProblemProps): ReactNode {
  const t = useT(ASSISTANT_MESSAGES);
  const help = <PageLink href="/help" place={place} testId="assistant-help">{t("openHelp")}</PageLink>;
  const aiSettings = (words: string) => <PageLink href="/settings/ai" place={place} testId="assistant-ai-settings">{words}</PageLink>;
  switch (problem) {
    case "busy":
    case "tooLong":
      return null; // the words say it: wait, or shorten the text in the box
    case "dayCap":
      return help;
    case "monthCap":
      return <>{help}{owner && aiSettings(t("ownerBudget"))}</>;
    case "aiBudget":
      return owner ? aiSettings(t("ownerBudget")) : <span>{t("askOwner")}</span>;
    case "aiOff":
      return owner ? aiSettings(t("ownerAiOff")) : <span>{t("askOwner")}</span>;
    case "agencyChanged":
      return <Button size="sm" testId="assistant-reload" onClick={() => window.location.reload()}>{t("reload")}</Button>;
    case "signedOut":
      return <SignIn words={t("signIn")} />;
    case "error":
      return <Button size="sm" testId="assistant-try-again" onClick={onRetry}>{t("tryAgain")}</Button>;
  }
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
