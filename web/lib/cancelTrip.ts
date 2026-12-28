// web/lib/cancelTrip.ts — what the cancel dialog (components/pipeline/StageDialogs CancelDialog) compares: the charge a
// dry run was worked out with, and what the member set against what the dry run proposed.
import type { CancelPreview } from "@/lib/pipeline";
import type { ChargeMode } from "@/lib/retailPayments";

/** The charge a dry run was worked out with, as a comparable key ("policy" for the policy's own charge). */
export function chargeKey(charge: Record<string, string> | null | undefined): string {
  return charge === undefined ? "policy" : charge === null ? "invalid" : JSON.stringify(charge);
}

/** The refund asked back per payment as the dry run prefills it. */
export function refundsOf(preview: CancelPreview): Record<string, string> {
  return Object.fromEntries((preview.payments ?? []).filter((p) => !p.needs_invoice).map((p) => [p.payment_id, p.refund_amount]));
}

/** AA-1238: something the member set would be lost: a charge other than the policy's, a refund other than the proposed
 *  one, a commission kept. A cancellation that waits for AA has nothing left to set. */
export function cancelChanged(mode: ChargeMode, preview: CancelPreview | null, refunds: Record<string, string>, kept: Record<string, boolean>): boolean {
  if (preview?.cancellation?.status === "pending") return false;
  if (mode !== "policy") return true;
  if (!preview) return false;
  const proposed = refundsOf(preview);
  return Object.values(kept).some(Boolean) || Object.keys(proposed).some((id) => refunds[id] !== proposed[id]);
}
