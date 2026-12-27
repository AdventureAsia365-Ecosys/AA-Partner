"use client";
// web/components/useFormChanged.tsx — AA-1238: whether a form whose fields the browser holds (read with FormData when it
// is sent) shows something else than when it opened, for `useUnsavedClose`. Text typed back to what it was is no change.
//
// `const typed = useFormChanged();` then `<form {...typed.formProps} onSubmit={...}>`. One tracker follows one open form
// at a time; when that form goes away it is clean again. Call `typed.saved()` after a save that leaves the form open.
import { useCallback, useRef, useState } from "react";

/** What the person sees in the fields. A hidden field is skipped: it only repeats a field that is shown (DateInput). */
function shownIn(form: HTMLFormElement): string {
  const values = [...form.elements].map((el) => {
    if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return el.value;
    if (!(el instanceof HTMLInputElement) || el.type === "hidden") return null;
    return el.type === "checkbox" || el.type === "radio" ? el.checked : el.value;
  });
  return JSON.stringify(values);
}

export function useFormChanged() {
  const [changed, setChanged] = useState(false);
  const form = useRef<HTMLFormElement | null>(null);
  const opened = useRef("");

  const ref = useCallback((node: HTMLFormElement | null) => {
    if (!node) return;
    form.current = node;
    opened.current = shownIn(node);
    return () => {
      form.current = null;
      setChanged(false);
    };
  }, []);
  const onChange = useCallback((e: React.FormEvent<HTMLFormElement>) => setChanged(shownIn(e.currentTarget) !== opened.current), []);
  const saved = useCallback(() => {
    if (form.current) opened.current = shownIn(form.current);
    setChanged(false);
  }, []);

  return { changed, formProps: { ref, onChange }, saved };
}
