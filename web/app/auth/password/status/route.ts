// GET /auth/password/status — does this browser hold a live step-up for the signed-in person (AA-1276)? Answers
// { confirmed, expiresAt } only: the step-up tokens never leave the server. The page reads it to show either
// "Confirm it's you" or the password form.
import type { NextRequest } from "next/server";
import { requestConfig } from "@/lib/config";
import { readStepUp } from "@/lib/passwordStepUp";
import { json } from "@/lib/respond";
import { accessValid, readSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  const cfg = requestConfig(request);
  if (!cfg.authConfigured) return json({ detail: "unavailable" }, 503);
  const session = readSession(cfg, request.cookies);
  if (!accessValid(session)) return json({ detail: "sign_in_again" }, 401);
  const stepUp = readStepUp(cfg, request.cookies, session.sub);
  return json({ confirmed: !!stepUp, expiresAt: stepUp ? stepUp.exp : null });
}
