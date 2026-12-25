// web/components/Refusal.tsx — AA-1334: a refused money action in words, beside the button that was pressed.
import { K, TYPE } from "@/app/_kit";

export function Refusal({ text, testId }: { text: string | null | undefined; testId: string }) {
  if (!text) return null;
  return (
    <span role="alert" data-testid={testId} style={{ display: "block", flexBasis: "100%", fontSize: TYPE.caption, color: K.danger }}>
      {text}
    </span>
  );
}
