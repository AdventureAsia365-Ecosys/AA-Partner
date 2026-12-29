"use client";
// web/components/settings/tripPlannerShared.tsx — what the sections of the Trip planner module page share: how a change
// is sent (the CRM page through its BFF, the Content studio page through its own route handler) and the line that says
// how it went. Used by TripPlannerModuleView.tsx and TripPlannerBrand.tsx.
import { createContext } from "react";
import { K, TYPE } from "@/app/_kit";
import { bffSend, type BffResult } from "@/lib/bffClient";

/** One change of the module ("trip-planner/<x>"). The CRM page sends it through its BFF; the Content studio page
 * (an agency without the CRM, app/(studio)/portal/account/trip-planner) through its own route handler. A DELETE may be
 * sent while the page is being left (the undo toast commits then), so both senders keep it alive. */
export type PlannerSend = <T>(method: "PUT" | "POST" | "DELETE", path: string, body?: unknown) => Promise<BffResult<T>>;
export const crmSend: PlannerSend = (method, path, body) =>
  bffSend(method, path, body, { renew: true, keepalive: method === "DELETE" });
export const SendContext = createContext<PlannerSend>(crmSend);

export type Msg = { tone: "danger" | "success"; text: string } | null;

export function Message({ msg, testId }: { msg: Msg; testId: string }) {
  if (!msg) return null;
  return (
    <p role={msg.tone === "danger" ? "alert" : "status"} data-testid={testId}
       style={{ margin: 0, fontSize: TYPE.caption, color: msg.tone === "danger" ? K.danger : K.success }}>
      {msg.text}
    </p>
  );
}
