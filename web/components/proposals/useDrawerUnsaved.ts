"use client";
// web/components/proposals/useDrawerUnsaved.ts — AA-1484: what the builder's drawer holds that is not added yet: its own
// option fields (compared with how it opened), the "extra nights" form and the catalogue / AI ideas tab, which hold
// their own fields. It tells the page (`useBlockDrawer`), and says how the drawer closes after an add.
import { useState } from "react";
import { useReportUnsaved } from "@/components/useReportUnsaved";

export interface DrawerClose {
  /** Closes the drawer, after its question when something is unsaved. */
  onClose: () => void;
  /** Closes after an add, without a question. */
  onAdded?: () => void;
  /** AA-1238 / AA-1484: told whether the drawer (its "extra nights" form too) holds something not added or sent. */
  onUnsaved?: (unsaved: boolean) => void;
  /** Runs an action that would drop what is typed in the drawer, after its question (useBlockDrawer). */
  ifClean?: (go: () => void) => void;
}

export function useDrawerUnsaved(fields: unknown[], { onClose, onAdded = onClose, onUnsaved, ifClean = (go) => go() }: DrawerClose) {
  const typed = JSON.stringify(fields);
  const [opened, setOpened] = useState(typed);
  const [saving, setSaving] = useState(false);
  const [extra, setExtra] = useState(false);
  const [more, setMore] = useState(false);
  const own = typed !== opened;
  useReportUnsaved(own || extra || more, saving, onUnsaved);

  /** Adds an option from the drawer's own fields; once it is in the block they hold nothing unsaved, and the drawer
   *  closes. The "extra nights" form typed in and not sent still asks. */
  async function add(write: () => Promise<boolean>) {
    setSaving(true);
    const ok = await write();
    setSaving(false);
    if (!ok) return;
    setOpened(typed);
    (extra ? onClose : onAdded)();
  }
  return {
    add,
    setExtra,
    setMore,
    /** After an add from the catalogue, add-on or AI ideas tab. */
    addedFromTab: own || extra ? onClose : onAdded,
    /** The catalogue and AI ideas fields go away with their tab. */
    leaveTab: (go: () => void) => (more ? ifClean(go) : go()),
  };
}
