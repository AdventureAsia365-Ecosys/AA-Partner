// web/components/pipeline/StageStepper.tsx — AA-1329: the trip header's stage stepper (Inquiry → … → Completed). The
// current step carries aria-current="step"; the steps before it read as done. A lost or cancelled trip is off the
// path: every step reads as to do and the header's badge names the stage. Wraps on a phone (no sideways scroll).
import { Check } from "lucide-react";
import { K, SPACE, TYPE } from "@/app/_kit";
import { t, type Lang } from "@/lib/i18n";
import { stageLabel, type Stage } from "@/lib/pipeline";
import { stepStates, type StageStep } from "@/lib/tripTabs";

export function StageStepper({ stage, lang }: { stage: Stage; lang: Lang }) {
  const steps = stepStates(stage);
  return (
    <ol
      aria-label={t(lang, "tripTabs.stepper")}
      data-testid="trip-stepper"
      data-stage={stage}
      style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: `${SPACE.sm} ${SPACE.xs}`, alignItems: "center" }}
    >
      {steps.map(({ step, state }, i) => (
        <Step key={step} step={step} state={state} first={i === 0} lang={lang} />
      ))}
    </ol>
  );
}

type StepState = "done" | "current" | "todo";
const TEXT: Record<StepState, string> = { done: K.body, current: K.ink, todo: K.muted };
const RING: Record<StepState, string> = { done: K.accentBorder, current: K.accentBorder, todo: K.line2 };
const LINK: Record<StepState, string> = { done: K.accentBorder, current: K.accentBorder, todo: K.line };

function Step({ step, state, first, lang }: { step: StageStep; state: StepState; first: boolean; lang: Lang }) {
  const on = state === "current";
  return (
    <li
      data-step={step}
      data-state={state}
      aria-current={on ? "step" : undefined}
      style={{ display: "flex", alignItems: "center", gap: SPACE.xs, fontSize: TYPE.caption, color: TEXT[state], fontWeight: on ? 600 : 400 }}
    >
      {!first && <span aria-hidden="true" style={{ width: 14, height: 1, background: LINK[state] }} />}
      <span
        aria-hidden="true"
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 16,
          height: 16,
          borderRadius: 999,
          border: `1px solid ${RING[state]}`,
          background: on ? K.accentTint : "transparent",
          color: K.accentDeep,
        }}
      >
        {state === "done" ? <Check size={10} /> : null}
      </span>
      <span>{stageLabel(lang, step)}</span>
    </li>
  );
}
