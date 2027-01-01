// web/app/kit-gallery/assistantStates.ts — AA-704: the states of the assistant's panel the visual run captures
// (/kit-gallery?assistant=<state>, e2e/visual/pages.ts). Invented data only; nothing is asked.
import type { AssistantPanelProps } from "@/components/assistant/AssistantPanel";
import type { Phase } from "@/components/assistant/useAssistant";
import type { AskPage } from "@/lib/assistant/page";
import type { ShownTurn } from "@/lib/assistant/turn";

const TRIP = "00000000-0000-4000-8000-000000000704";
const HOME: AskPage = { area: "crm", key: "home", trip_id: null, piece_id: null };
const TRIP_PAGE: AskPage = { area: "crm", key: "trip", trip_id: TRIP, piece_id: null };
const QUESTION = "What is still open on this trip?";

const ANSWERED: Extract<ShownTurn, { outcome: "answered" }> = {
  outcome: "answered",
  text: "Two things are open on this trip.\n\nThe deposit invoice is due on 12 January, and one passport has a problem to check. The trip waits on the client.",
  ai: { generator: "gallery", generatedAt: "2026-01-05T08:00:00Z" },
  sources: [
    { kind: "lookup", tool: "trip_status" },
    { kind: "help", title: "The pipeline", href: "/help#using-pipeline" },
    { kind: "help", title: "CRM guide: Money and follow-up", href: null },
  ],
  links: [{ key: "crm.trip", href: `/pipeline/${TRIP}` }, { key: "crm.payments", href: "/payments" }],
  unavailable: [],
};

type State = Pick<AssistantPanelProps, "page" | "text"> & { phase: Phase; closed?: boolean };

export const ASSISTANT_STATES = {
  // The panel closed: the button in the top bar, which must not scroll sideways at 390.
  button: { page: HOME, text: "", phase: { kind: "ask" }, closed: true },
  ask: { page: HOME, text: "", phase: { kind: "ask" } },
  answered: { page: TRIP_PAGE, text: "", phase: { kind: "result", question: QUESTION, turn: ANSWERED } },
  refused: {
    page: HOME,
    text: "Move the trip to Booked and send the invoice",
    phase: {
      kind: "result",
      question: "Move the trip to Booked and send the invoice",
      turn: { outcome: "refused", refusal: "write_not_supported", links: [{ key: "crm.pipeline", href: "/pipeline" }] },
    },
  },
  busy: { page: HOME, text: QUESTION, phase: { kind: "problem", problem: "busy" } },
  unavailable: {
    page: TRIP_PAGE,
    text: "",
    phase: { kind: "result", question: QUESTION, turn: { ...ANSWERED, unavailable: ["trip_invoices", "my_tasks"] } },
  },
  "too-long": { page: HOME, text: "Why does this trip wait? ".repeat(21).trim(), phase: { kind: "ask" } },
} satisfies Record<string, State>;

export type AssistantState = keyof typeof ASSISTANT_STATES;
export const GALLERY_MAX_CHARS = 500; // technical-constant: demo data, the real limit comes from the config
export const GALLERY_RETENTION_DAYS = 90; // technical-constant: demo data, the real number comes from the config

export function assistantState(value: unknown): AssistantState | null {
  return typeof value === "string" && Object.hasOwn(ASSISTANT_STATES, value) ? (value as AssistantState) : null;
}
