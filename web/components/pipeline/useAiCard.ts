"use client";
// web/components/pipeline/useAiCard.ts — AA-1238: when the drawer of an AI card (AI draft, supplier confirmation) may
// close without a question. It asks while a result is not decided on (a paid run nobody can get back), while one is
// being made, and for a text typed since the last decision. Leaving drops all of it, so nothing of one message shows for
// the next, and a result that arrives after that is not shown.
import { useRef, useState } from "react";
import { useUnsavedClose } from "@/app/_kit/core/useUnsavedClose";

export interface AiCardState {
  open: boolean;
  /** The text typed in the card. */
  typed: string;
  /** The result on screen, null while there is none (and while one is being made). */
  result: unknown;
  /** The result waits for Copy / Save or Discard unless `done` is set. */
  decidable: boolean;
  done: unknown;
  busy: boolean;
  /** Empties and closes the drawer. */
  onLeave: () => void;
}

export function useAiCard({ open, typed, result, decidable, done, busy, onLeave }: AiCardState) {
  const [used, setUsed] = useState(""); // the text of the last result decided on
  const run = useRef(0);
  const making = busy && result === null; // also for the same text again, when `typed` is `used`
  const changed = making || (decidable && !done) || typed !== used;
  const deciding = busy && result !== null; // Save, Copy or Discard is being sent
  const { ifClean, unsavedDialog } = useUnsavedClose(changed, { saving: deciding, open });
  return {
    unsavedDialog,
    /** While a decision is being sent the drawer stays: a refusal is shown in it, with the result still there. */
    close: () => {
      if (deciding) return;
      ifClean(() => {
        run.current += 1;
        setUsed("");
        onLeave();
      });
    },
    decided: () => setUsed(typed),
    /** Call before a request; the function says whether its answer is still for the card as it is now. */
    begin: () => {
      const turn = run.current;
      return () => turn === run.current;
    },
  };
}
