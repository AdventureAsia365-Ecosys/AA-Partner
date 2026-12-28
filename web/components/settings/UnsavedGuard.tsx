"use client";
// web/components/settings/UnsavedGuard.tsx — AA-1335: a settings page with unsaved changes warns before it is left. The
// kit has its own since AA-1238 (core/useLeaveGuard.tsx, inside useKitForm): Settings > Team and Mailbox use that one; the
// settings forms not yet on the kit form hook use this one.
//
// <UnsavedGuard> wraps the pages (app/(crm)/settings/layout.tsx). A form calls `useUnsaved(values)` and
// `markSaved()` after its save; outside a guard the hook does nothing (the Content studio's Trip planner page, tests).
// What is caught: a link clicked anywhere in the app (the sidebar too) asks with the kit confirm; Back / Forward asks
// the same way where the browser has the Navigation API; closing, reloading and leaving the site ask with the
// browser's own dialog. What is not: a page the app itself opens from code (router.push).
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useConfirm } from "@/components/useConfirm";

export interface UnsavedWords {
  title: string;
  body: string;
  leave: string;
  stay: string;
}

type Report = (id: string, dirty: boolean) => void;
const UnsavedContext = createContext<Report | null>(null);

/** Report one form's state to the page's guard. */
export function useUnsavedFlag(dirty: boolean): void {
  const report = useContext(UnsavedContext);
  const id = useId();
  useEffect(() => {
    report?.(id, dirty);
    return () => report?.(id, false);
  }, [report, id, dirty]);
}

/** A form whose values live in state: dirty while they differ from the ones last saved. `markSaved()` takes the values
 *  of the render it is called from (what was sent), or the ones given; what is typed during the save stays unsaved. */
export function useUnsaved(values: unknown): { dirty: boolean; markSaved: (saved?: unknown) => void } {
  const now = JSON.stringify(values);
  const [saved, setSaved] = useState(now);
  const dirty = now !== saved;
  useUnsavedFlag(dirty);
  return { dirty, markSaved: (next) => setSaved(next === undefined ? now : JSON.stringify(next)) };
}

/** A form of uncontrolled fields: unsaved from the first change until `clear()` (its save went through). */
export function useTouched(): { onChange: () => void; clear: () => void } {
  const [touched, setTouched] = useState(false);
  useUnsavedFlag(touched);
  return { onChange: () => setTouched(true), clear: () => setTouched(false) };
}

/** The part of the Navigation API used here (not in every browser, nor in TypeScript's DOM types). */
interface NavigateEventLike extends Event {
  navigationType: string;
  destination: { key: string };
}
interface NavigationLike extends EventTarget {
  traverseTo: (key: string) => unknown;
}

/** The same-site link a plain click opens in this tab, when it leads to another page. */
function leavingLink(event: MouseEvent): HTMLAnchorElement | null {
  const plain = event.button === 0 && ![event.metaKey, event.ctrlKey, event.shiftKey, event.altKey].some(Boolean);
  if (event.defaultPrevented || !plain || !(event.target instanceof Element)) return null;
  const link = event.target.closest<HTMLAnchorElement>("a[href]:not([download])");
  if (!link || !["", "_self"].includes(link.target)) return null;
  const to = new URL(link.href, window.location.href);
  return to.origin === window.location.origin && to.pathname !== window.location.pathname ? link : null;
}

export function UnsavedGuard({ words, children }: { words: UnsavedWords; children: ReactNode }) {
  const dirtyForms = useRef(new Set<string>());
  // The person chose to leave: nothing asks again until the next page is there.
  const leaving = useRef(false);
  const pathname = usePathname();
  const { confirm, dialog } = useConfirm();

  const report = useCallback<Report>((id, dirty) => {
    if (dirty) dirtyForms.current.add(id);
    else dirtyForms.current.delete(id);
  }, []);
  const request = useMemo(
    () => ({ title: words.title, body: words.body, confirmLabel: words.leave, cancelLabel: words.stay, destructive: true, testId: "unsaved-confirm" }),
    [words.title, words.body, words.leave, words.stay],
  );

  useEffect(() => {
    leaving.current = false;
  }, [pathname]);

  useEffect(() => {
    const asks = () => dirtyForms.current.size > 0 && !leaving.current;
    async function ask(go: () => void) {
      if ((await confirm(request)) === null) return;
      leaving.current = true;
      go();
    }
    const onClick = (event: MouseEvent) => {
      const link = asks() ? leavingLink(event) : null;
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      // The link's own click again (next/link, a menu entry), or its address when the menu holding it has closed.
      void ask(() => (link.isConnected ? link.click() : window.location.assign(link.href)));
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      if (asks()) event.preventDefault();
    };
    const navigation = (window as { navigation?: NavigationLike }).navigation;
    const onNavigate = (event: Event) => {
      const { navigationType, destination } = event as NavigateEventLike;
      if (navigationType !== "traverse" || !event.cancelable || !asks()) return;
      event.preventDefault();
      void ask(() => navigation?.traverseTo(destination.key));
    };
    window.addEventListener("click", onClick, true); // before React's own listeners (next/link)
    window.addEventListener("beforeunload", onUnload);
    navigation?.addEventListener("navigate", onNavigate);
    return () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onUnload);
      navigation?.removeEventListener("navigate", onNavigate);
    };
  }, [confirm, request]);

  return (
    <UnsavedContext.Provider value={report}>
      {children}
      {dialog}
    </UnsavedContext.Provider>
  );
}
