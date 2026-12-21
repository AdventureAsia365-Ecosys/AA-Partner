// web/components/pipeline/StageStepper.tsx — AA-1329: the trip header's stage stepper (Inquiry → … → Completed). The
// current step carries aria-current="step"; the steps before it read as done. A lost or cancelled trip is off the
// path: every step reads as to do and the header's badge names the stage. Wraps on a phone (no sideways scroll).
import { Check } from "lucide-react";
import { K, SPACE, TYPE } from "@/app/_kit";
import { t, type Lang } from "@/lib/i18n";
import { stageLabel, type Stage } from "@/lib/pipeline";
import { stepStates } from "@/lib/tripTabs";

export function StageStepper({ stage, lang }: { stage: Stage; lang: Lang }) {
  const steps = stepStates(stage);
  return (
    <ol
      aria-label={t(lang, "tripTabs.stepper")}
      data-testid="trip-stepper"
      data-stage={stage}
      style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: `${SPACE.sm} ${SPACE.xs}`, alignItems: "center" }}
    >
      {steps.map(({ step, state }, i) => {
        const on = state === "current";
        const done = state === "done";
        return (
          <li
            key={step}
            data-step={step}
            data-state={state}
            aria-current={on ? "step" : undefined}
            style={{ display: "flex", alignItems: "center", gap: SPACE.xs, fontSize: TYPE.caption, color: on ? K.ink : done ? K.body : K.muted, fontWeight: on ? 600 : 400 }}
          >
            {i > 0 && <span aria-hidden="true" style={{ width: 14, height: 1, background: done || on ? K.accentBorder : K.line }} />}
            <span
              aria-hidden="true"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 16,
                height: 16,
                borderRadius: 999,
                border: `1px solid ${on || done ? K.accentBorder : K.line2}`,
                background: on ? K.accentTint : "transparent",
                color: K.accentDeep,
              }}
            >
              {done ? <Check size={10} /> : null}
            </span>
            <span>{stageLabel(lang, step)}</span>
          </li>
        );
      })}
    </ol>
  );
}
