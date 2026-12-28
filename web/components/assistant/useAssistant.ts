"use client";
// web/components/assistant/useAssistant.ts
// AA-704 — the state of the assistant for one page load: what GET /api/assistant said, the typed text, the page asked
// about and where the one question stands. Nothing goes to browser storage. Closing the panel keeps the text and drops an
// answer that comes later; a new question replaces the old answer.
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useLang } from "@/app/_kit";
import { askAssistant, questionLength, readSetup, type AskOutcome, type AskProblem, type AssistantSetup } from "@/lib/assistant/client";
import { askPage, type AskPage, type AssistantArea } from "@/lib/assistant/page";
import type { ShownTurn } from "@/lib/assistant/turn";

export type PanelProblem = Exclude<AskProblem, "assistantOff">;

export type Phase =
  | { kind: "ask" }
  | { kind: "loading" }
  | { kind: "result"; question: string; turn: Exclude<ShownTurn, { outcome: "error" }> }
  | { kind: "problem"; problem: PanelProblem; retryAfter?: number };

const ASK: Phase = { kind: "ask" };
const BUSY_WAIT_S = 10; // technical-constant: when a busy answer has no Retry-After

/** Stays when the panel is closed and opened again: asking again cannot help (or, when busy, not yet). */
const LASTING: ReadonlySet<PanelProblem> = new Set(["busy", "dayCap", "monthCap", "aiBudget", "aiToday", "agencyChanged", "aiOff"]);

/** Send is off while this lasts. */
export const sendBlocked = (phase: Phase) => phase.kind === "loading" || (phase.kind === "problem" && LASTING.has(phase.problem));

/** A question that can be sent: not empty, not over the limit. */
function fits(text: string, maxChars: number): boolean {
  const length = questionLength(text);
  return length > 0 && length <= maxChars;
}

function firstPhase(setup: AssistantSetup): Phase {
  if (!setup.aiEnabled) return { kind: "problem", problem: "aiOff" };
  return setup.turnsLeftToday === 0 ? { kind: "problem", problem: "dayCap" } : ASK;
}

const pageNow = (area: AssistantArea) => askPage(area, window.location.pathname, window.location.search);
const samePage = (a: AskPage, b: AskPage) => a.key === b.key && a.trip_id === b.trip_id && a.piece_id === b.piece_id;

export function useAssistant(area: AssistantArea) {
  const lang = useLang();
  const [setup, setSetup] = useState<AssistantSetup | null>(null);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<AskPage | null>(null);
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>(ASK);
  /** The number of the question whose answer is wanted; 0 = none. A late answer is dropped, a second send refused. */
  const wanted = useRef(0);
  const asked = useRef(0);

  useEffect(() => {
    let live = true;
    void readSetup(area).then((found) => {
      if (!live || !found) return;
      setSetup(found);
      setPhase(firstPhase(found));
    });
    return () => {
      live = false;
    };
  }, [area]);

  // Busy: Send comes back by itself after the time the API gave.
  const busyFor = phase.kind === "problem" && phase.problem === "busy" ? (phase.retryAfter ?? BUSY_WAIT_S) : null;
  useEffect(() => {
    if (busyFor === null) return;
    const timer = setTimeout(() => setPhase(ASK), busyFor * 1000);
    return () => clearTimeout(timer);
  }, [busyFor]);

  // Back or Forward with the panel open: the answers are about a page that is gone, so the panel closes (the text stays).
  const leftPage = () => page !== null && !samePage(page, pageNow(area));
  const onMove = useEffectEvent(() => {
    if (leftPage()) close();
  });
  useEffect(() => {
    if (!open) return;
    window.addEventListener("popstate", onMove);
    return () => window.removeEventListener("popstate", onMove);
  }, [open]);

  function openPanel() {
    setPage(pageNow(area));
    setOpen(true);
  }

  function close() {
    wanted.current = 0;
    setOpen(false);
    setPhase((p) => (p.kind === "problem" && LASTING.has(p.problem) ? p : ASK));
  }

  function show(question: string, out: AskOutcome) {
    if (out.ok) {
      setPhase({ kind: "result", question, turn: out.turn });
      if (out.turn.outcome === "answered") setText("");
    } else if (out.problem === "assistantOff") {
      setOpen(false);
      setSetup(null);
    } else {
      setPhase({ kind: "problem", problem: out.problem, retryAfter: out.retryAfter });
    }
  }

  async function send() {
    if (!setup || !page || wanted.current !== 0 || sendBlocked(phase) || !fits(text, setup.maxQuestionChars)) return;
    if (leftPage()) return close();
    asked.current += 1;
    const mine = asked.current;
    wanted.current = mine;
    setPhase({ kind: "loading" });
    const question = text.trim();
    const out = await askAssistant({ question, lang, page, agency: setup.agency });
    if (wanted.current !== mine) return;
    wanted.current = 0;
    show(question, out);
  }

  return { setup, open, page, text, setText, phase, openPanel, close, send };
}
