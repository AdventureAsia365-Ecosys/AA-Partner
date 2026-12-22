// web/components/AaSimulatedPill.tsx — AA-1471 (booking.b2b.v1 1.25): the pill on an AA price that Adventure Asia made
// up for the pilot rehearsal. The words are AA's own, shown as sent (plain text, never translated, never HTML); a real
// price has no label and renders nothing. A long label wraps inside its container. No hooks: server pages render it.
import { Badge } from "@/app/_kit";

export function AaSimulatedPill({ label }: { label: string | null | undefined }) {
  if (!label) return null;
  return (
    <span data-testid="aa-simulated-price" style={{ display: "block", minWidth: 0, maxWidth: "100%" }}>
      <Badge tone="warning" style={{ whiteSpace: "normal", overflowWrap: "anywhere", textAlign: "left" }}>{label}</Badge>
    </span>
  );
}
