// @vitest-environment jsdom
// AA-704: the panel's file cannot be loaded (a deploy while the page was open): the panel says so and the page stays.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ASSISTANT_MESSAGES } from "@/lib/i18nAssistant";
import { AGENCY } from "./assistantHelpers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/components/assistant/AssistantPanel", () => {
  throw new Error("Loading chunk failed");
});
const { AssistantAsk } = await import("@/components/assistant/AssistantAsk");
afterEach(() => vi.unstubAllGlobals());

const el = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

it("says that the panel could not be opened, with Reload", async () => {
  vi.stubGlobal("fetch", vi.fn(async () =>
    Response.json({ show: true, agency: AGENCY, ai_enabled: true, max_question_chars: 500, turns_left_today: 5, retention_days: 90 })));
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(AssistantAsk, { area: "crm", owner: true, studioOrigin: "" })));
  await act(async () => el("assistant-open")!.click());
  await vi.waitFor(() => expect(el("assistant-load-failed")).not.toBeNull());
  expect(el("assistant-load-failed")!.textContent).toBe(ASSISTANT_MESSAGES.en["problem.load"] + ASSISTANT_MESSAGES.en.reload);
  expect(el("assistant-open")).not.toBeNull();
  act(() => root.unmount());
});
