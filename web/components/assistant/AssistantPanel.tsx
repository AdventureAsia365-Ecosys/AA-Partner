"use client";
// web/components/assistant/AssistantPanel.tsx
// AA-704 — the assistant's panel: the kit Drawer (focus trap, Escape, focus return) with the question box on top and the
// one answer under it. It only draws: the question, the answer and the calls are in useAssistant.ts, so the kit gallery
// (app/kit-gallery) shows every state without a call. Loaded on the first open (AssistantAsk.tsx).
import { useId, useRef, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import { AiNotice, Button, Drawer, Field, K, SPACE, TYPE, Textarea, useLang, useT } from "@/app/_kit";
import { questionLength } from "@/lib/assistant/client";
import type { AskPage, AssistantArea } from "@/lib/assistant/page";
import { ASSISTANT_MESSAGES, type AssistantText } from "@/lib/i18nAssistant";
import { AssistantProblem } from "./AssistantProblem";
import { AssistantResult } from "./AssistantResult";
import type { LinkPlace } from "./PageLink";
import { sendBlocked, type Phase } from "./useAssistant";

export interface AssistantPanelProps {
  page: AskPage;
  owner: boolean;
  studioOrigin: string;
  maxChars: number;
  /** Days a question and its answer are kept. */
  retentionDays: number;
  text: string;
  onText: (text: string) => void;
  phase: Phase;
  onSend: () => void;
  onClose: () => void;
}

const quiet = { margin: 0, fontSize: TYPE.small, color: K.muted } as const;

const EXAMPLES: Readonly<Record<AssistantArea, readonly AssistantText[]>> = {
  crm: ["example.crm.1", "example.crm.2", "example.crm.3"],
  studio: ["example.studio.1", "example.studio.2", "example.studio.3"],
};

export function AssistantPanel(props: AssistantPanelProps) {
  const { page, phase, text, onText, onClose } = props;
  const t = useT(ASSISTANT_MESSAGES);
  const box = useRef<HTMLTextAreaElement>(null);
  const aiOff = phase.kind === "problem" && phase.problem === "aiOff";
  return (
    <Drawer open onClose={onClose} title={t("title")} width={520} initialFocusRef={box} testId="assistant-panel">
      <div style={{ display: "grid", gap: SPACE.lg, minWidth: 0 }}>
        {!aiOff && <Question {...props} box={box} />}
        {/* Always there, so a screen reader hears the text when it comes in. */}
        <p role="status" data-testid="assistant-status" style={quiet}>{phase.kind === "loading" ? t("loading") : ""}</p>
        {phase.kind === "ask" && !text && (
          <Examples area={page.area} onPick={(example) => { onText(example); box.current?.focus(); }} />
        )}
        <Outcome {...props} />
      </div>
    </Drawer>
  );
}

/** The one answer, or why there is none. */
function Outcome({ page, owner, studioOrigin, phase, onSend, onClose }: AssistantPanelProps) {
  const place: LinkPlace = { area: page.area, studioOrigin, onNavigate: onClose };
  if (phase.kind === "problem") return <AssistantProblem problem={phase.problem} owner={owner} place={place} onRetry={onSend} />;
  if (phase.kind !== "result") return null;
  return <AssistantResult question={phase.question} turn={phase.turn} pageTripId={page.trip_id} place={place} />;
}

type QuestionProps = AssistantPanelProps & { box: RefObject<HTMLTextAreaElement | null> };

/** What the panel is for, the page the question is about, and the box. */
function Question(props: QuestionProps) {
  const { page, phase } = props;
  const t = useT(ASSISTANT_MESSAGES);
  const lang = useLang();
  const answered = phase.kind === "result" && phase.turn.outcome === "answered";
  const about = page.trip_id ? t("aboutTrip") : page.piece_id ? t("aboutPiece") : null;
  return (
    <>
      <p style={quiet}>{t("intro")}</p>
      {about && <p data-testid="assistant-about" style={{ ...quiet, color: K.body, fontWeight: 600 }}>{about}</p>}
      {/* One notice at a time: above the box until an answer is shown, then under the answer. */}
      {!answered && <AiNotice variant="assistant" lang={lang} testId="assistant-notice" />}
      <QuestionForm {...props} />
      <p data-testid="assistant-storage" style={{ ...quiet, fontSize: TYPE.caption }}>{t("storage", props.retentionDays)}</p>
    </>
  );
}

function QuestionForm({ maxChars, text, onText, phase, onSend, box }: QuestionProps) {
  const t = useT(ASSISTANT_MESSAGES);
  const keysId = useId();
  const length = questionLength(text);
  const over = length - maxChars;
  const busy = phase.kind === "loading";
  const off = sendBlocked(phase) || length === 0 || over > 0;

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!off) onSend();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    <form onSubmit={submit} data-testid="assistant-form" style={{ display: "grid", gap: SPACE.sm, minWidth: 0 }}>
      <Field label={t("question")} hint={t("count", length, maxChars)} error={over > 0 ? t("overLimit", length, maxChars, over) : undefined}>
        <Textarea ref={box} rows={4} value={text} readOnly={busy} onChange={(e) => onText(e.target.value)} onKeyDown={onKeyDown}
          data-testid="assistant-question" />
      </Field>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
        {/* aria-disabled, not disabled: a button that goes off while it has the focus would drop the focus. */}
        <Button type="submit" variant="primary" testId="assistant-send" aria-disabled={off} aria-busy={busy} aria-describedby={keysId}
          style={off ? { opacity: 0.5, cursor: "not-allowed" } : undefined}>
          {busy ? t("sending") : t("send")}
        </Button>
        <span id={keysId} style={{ flex: "1 1 200px", fontSize: TYPE.caption, color: K.muted }}>{t("keys")}</span>
      </div>
    </form>
  );
}

function Examples({ area, onPick }: { area: AssistantArea; onPick: (text: string) => void }) {
  const t = useT(ASSISTANT_MESSAGES);
  return (
    <div data-testid="assistant-examples" style={{ display: "grid", gap: SPACE.sm, justifyItems: "start", minWidth: 0 }}>
      <p style={quiet}>{t("examples")}</p>
      {EXAMPLES[area].map((key) => (
        <Button key={key} variant="ghost" size="sm" onClick={() => onPick(t(key))} style={{ textAlign: "left", whiteSpace: "normal" }}>
          {t(key)}
        </Button>
      ))}
    </div>
  );
}
