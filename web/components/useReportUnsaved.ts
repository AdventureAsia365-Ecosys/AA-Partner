"use client";
// web/components/useReportUnsaved.ts — AA-1484: a part of an editor tells the component that closes it whether it holds
// something typed that is not saved (`useUnsavedClose` there asks). Nothing is unsaved while a save runs, nor once the
// part is gone.
import { useEffect } from "react";

export function useReportUnsaved(changed: boolean, saving: boolean, onUnsaved?: (unsaved: boolean) => void): void {
  const unsaved = changed && !saving;
  useEffect(() => {
    onUnsaved?.(unsaved);
    return () => onUnsaved?.(false);
  }, [unsaved, onUnsaved]);
}
