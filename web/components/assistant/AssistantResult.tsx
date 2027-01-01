"use client";
// web/components/assistant/AssistantResult.tsx
// AA-704 — the closed turn: an answer, "no answer" or a refusal. The text is plain text: no markdown, no HTML, no address
// made into a link; only `links` (checked in lib/assistant/turn.ts) are links. The answer carries the AI badge, the AI
// notice and the machine-readable mark; a refusal and "no answer" are the panel's own fixed words, so they carry none.
import { useEffect, useRef, type ReactNode } from "react";
import { AiNotice, K, SPACE, TYPE, useLang, useT } from "@/app/_kit";
import { STUDIO_MESSAGES } from "@/app/_kit/local/studio/studio.messages";
import { linkLabels, toolLabel, type LinkLabel } from "@/lib/assistant/labels";
import type { ShownTurn, TurnLink, TurnSource } from "@/lib/assistant/turn";
import { ASSISTANT_MESSAGES } from "@/lib/i18nAssistant";
import { NAV_MESSAGES } from "@/lib/i18nNav";
import { PageLink, type LinkPlace } from "./PageLink";

type Turn = Exclude<ShownTurn, { outcome: "error" }>;
type Answered = Extract<Turn, { outcome: "answered" }>;

const list = { margin: 0, paddingLeft: SPACE.lg, display: "grid", gap: SPACE.xs } as const;
const small = { margin: 0, fontSize: TYPE.small, color: K.muted, overflowWrap: "anywhere" } as const;
const wrap = { margin: 0, overflowWrap: "anywhere", whiteSpace: "pre-line", lineHeight: 1.55 } as const;

export function AssistantResult({ question, turn, pageTripId, place }: {
  question: string;
  turn: Turn;
  pageTripId: string | null;
  place: LinkPlace;
}) {
  const t = useT(ASSISTANT_MESSAGES);
  const heading = useRef<HTMLHeadingElement>(null);
  // A new turn moves the focus to its heading, so a keyboard or screen reader user reads on from there.
  useEffect(() => heading.current?.focus(), [turn]);
  const title = { answered: t("answer"), no_answer: t("noAnswerTitle"), refused: t("refusedTitle") }[turn.outcome];
  return (
    <section data-testid={`assistant-${turn.outcome.replace("_", "-")}`} style={{ display: "grid", gap: SPACE.md, minWidth: 0 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
        <h3 ref={heading} tabIndex={-1} data-testid="assistant-result-heading"
          style={{ margin: 0, fontSize: TYPE.body, fontWeight: 600, color: K.ink }}>
          {title}
        </h3>
        {turn.outcome === "answered" && <AiNotice variant="assistant" form="badge" testId="assistant-ai-badge" />}
      </div>
      <p style={small}>{t("youAsked")}: {question}</p>
      {turn.outcome === "answered" && <AnswerText turn={turn} />}
      {turn.outcome === "refused" && <p style={wrap}>{t(`refusal.${turn.refusal}`)}</p>}
      {turn.outcome === "no_answer" && <p style={wrap}>{t("noAnswer")}</p>}
      {turn.outcome !== "refused" && <Unavailable tools={turn.unavailable} />}
      {turn.outcome === "answered" && <Sources sources={turn.sources} place={place} />}
      <Links links={turn.links} orHelp={turn.outcome !== "answered"} pageTripId={pageTripId} place={place} />
    </section>
  );
}

function AnswerText({ turn }: { turn: Answered }) {
  const lang = useLang();
  return (
    <>
      <div data-testid="assistant-text" data-ai-generated="true" data-ai-generator={turn.ai.generator} data-ai-generated-at={turn.ai.generatedAt}
        style={{ display: "grid", gap: SPACE.sm, padding: SPACE.md, border: `1px solid ${K.line}`, borderRadius: 8, background: K.bg, color: K.body }}>
        {turn.text.split(/\n{2,}/).map((part, i) => <p key={i} style={wrap}>{part}</p>)}
      </div>
      <AiNotice variant="assistant" lang={lang} testId="assistant-ai-notice" />
    </>
  );
}

function Unavailable({ tools }: { tools: readonly string[] }) {
  const t = useT(ASSISTANT_MESSAGES);
  if (tools.length === 0) return null;
  const names = [...new Set(tools.map((tool) => t(toolLabel(tool))))].join(", ");
  return <p data-testid="assistant-unavailable" style={{ ...small, color: K.amber }}>{t("unavailable", names)}</p>;
}

function Group({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <div data-testid={testId} style={{ display: "grid", gap: SPACE.xs, fontSize: TYPE.small, minWidth: 0 }}>
      <h4 style={{ margin: 0, fontSize: TYPE.small, fontWeight: 600, color: K.ink }}>{title}</h4>
      <ul style={list}>{children}</ul>
    </div>
  );
}

function Sources({ sources, place }: { sources: readonly TurnSource[]; place: LinkPlace }) {
  const t = useT(ASSISTANT_MESSAGES);
  if (sources.length === 0) return null;
  return (
    <Group title={t("sources")} testId="assistant-sources">
      {sources.map((s) => {
        if (s.kind === "lookup") return <li key={s.tool}>{t(toolLabel(s.tool))}</li>;
        return <li key={s.title}>{s.href ? <PageLink href={s.href} place={place}>{s.title}</PageLink> : s.title}</li>;
      })}
    </Group>
  );
}

/** The pages to go to. A refusal or "no answer" without one gets Help, so there is always a next step. */
function Links({ links, orHelp, pageTripId, place }: {
  links: readonly TurnLink[];
  orHelp: boolean;
  pageTripId: string | null;
  place: LinkPlace;
}) {
  const t = useT(ASSISTANT_MESSAGES);
  const nav = useT(NAV_MESSAGES);
  const studio = useT(STUDIO_MESSAGES);
  const words = (label: LinkLabel): string => {
    if (label.from === "nav") return nav(label.key);
    if (label.from === "task") return t("link.taskTrip", label.n);
    return label.from === "own" ? t(label.key) : (studio as (key: string) => string)(label.key);
  };
  const shown = links.length === 0 && orHelp ? [{ key: "crm.help", href: "/help" }] : links;
  if (shown.length === 0) return null;
  const labels = linkLabels(shown, pageTripId);
  return (
    <Group title={t("goTo")} testId="assistant-links">
      {shown.map((l, i) => <li key={l.href}><PageLink href={l.href} place={place}>{words(labels[i])}</PageLink></li>)}
    </Group>
  );
}
