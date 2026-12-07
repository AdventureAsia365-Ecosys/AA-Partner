// e2e/mobile/collect.ts — AA-1386: the browser side of the phone measurement. An init script keeps LCP, Event Timing
// and layout shifts from the first paint of every document (where the engine has those APIs); collectBoxes() reads the
// interactive elements, text fields and fixed layers of the screen. Numbers and short labels only: never a field's
// value, never page text beyond a 40-character label of a control. The rules that judge them are in metrics.ts.
import type { Page } from "@playwright/test";
import type { Box, Timings } from "./metrics";

/** Installed with context.addInitScript: runs before any page script of every document. */
export const OBSERVER_SCRIPT = `(() => {
  const m = { lcp: null, cls: 0, events: [] };
  Object.defineProperty(window, "__aaMobile", { value: m, configurable: true });
  const watch = (type, fn, extra) => {
    try { new PerformanceObserver((l) => l.getEntries().forEach(fn)).observe(Object.assign({ type, buffered: true }, extra || {})); } catch (e) {}
  };
  watch("largest-contentful-paint", (e) => { m.lcp = e.renderTime || e.loadTime || e.startTime; });
  watch("layout-shift", (e) => { if (!e.hadRecentInput) m.cls += e.value; });
  watch("event", (e) => { if (e.interactionId) m.events.push({ at: e.startTime, d: e.duration }); }, { durationThreshold: 16 });
})();`;

interface RawTimings {
  ttfb: number | null;
  dcl: number | null;
  load: number | null;
  fcp: number | null;
  lcp: number | null;
  cls: number | null;
  events: { at: number; d: number }[];
}

/** The page's own timings; `since` (performance.now() of the step's tap) limits the interactions to this step. */
export async function readTimings(page: Page, since: number | null, tapToReady: number | null): Promise<Timings> {
  const raw = await page.evaluate((): RawTimings => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const fcp = performance.getEntriesByName("first-contentful-paint")[0];
    const m = (window as unknown as { __aaMobile?: { lcp: number | null; cls: number; events: { at: number; d: number }[] } }).__aaMobile;
    return {
      ttfb: nav ? nav.responseStart : null,
      dcl: nav ? nav.domContentLoadedEventEnd : null,
      load: nav && nav.loadEventEnd > 0 ? nav.loadEventEnd : null,
      fcp: fcp ? fcp.startTime : null,
      lcp: m ? m.lcp : null,
      cls: m ? m.cls : null,
      events: m ? m.events : [],
    };
  });
  const mine = raw.events.filter((e) => since === null || e.at >= since - 5).map((e) => e.d);
  return {
    ttfb: raw.ttfb,
    domContentLoaded: raw.dcl,
    load: raw.load,
    fcp: raw.fcp,
    lcp: raw.lcp,
    longestInteraction: mine.length ? Math.max(...mine) : null,
    cls: raw.cls,
    tapToReady,
  };
}

export async function pageNow(page: Page): Promise<number> {
  return page.evaluate(() => performance.now());
}

/** Interactive elements, text fields and fixed layers of the current screen, plus the document's scroll width. */
export async function collectBoxes(page: Page): Promise<{ boxes: Box[]; scrollWidth: number; viewport: { width: number; height: number } }> {
  return page.evaluate(() => {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const label = (el: Element): string => {
      const tid = el.getAttribute("data-testid") || el.closest("[data-testid]")?.getAttribute("data-testid");
      const aria = el.getAttribute("aria-label") || el.getAttribute("title");
      const isField = el.matches("input, textarea, select");
      const text = isField ? el.getAttribute("name") || el.getAttribute("type") || "" : (el.textContent || "").replace(/\s+/g, " ").trim();
      const name = (aria || text || "").slice(0, 40);
      return `${el.tagName.toLowerCase()}${tid ? `[${tid}]` : ""}${name ? ` "${name}"` : ""}`;
    };
    const shown = (el: Element): boolean => {
      const s = getComputedStyle(el);
      return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0;
    };
    const inScroller = (el: Element): boolean => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if ((ox === "auto" || ox === "scroll" || ox === "hidden" || ox === "clip") && p.scrollWidth > p.clientWidth + 1) return true;
      }
      return false;
    };
    const boxes: Box[] = [];
    const targetSel = 'a[href], button, [role="button"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], summary, input:not([type="hidden"]), select, textarea';
    for (const el of Array.from(document.querySelectorAll(targetSel))) {
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      // Only what is on, or right of / left of, the visible screen band (the step's screen), not the whole page.
      if (r.bottom < 0 || r.top > H) continue;
      const field = el.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]), textarea, select');
      // Inline links inside running text are exempt from 2.5.8 (the "inline" exception): skip links within a <p>.
      if (el.matches("a") && el.closest("p")) continue;
      boxes.push({
        label: label(el),
        kind: field ? "field" : "target",
        x: r.left,
        y: r.top,
        width: r.width,
        height: r.height,
        fontSize: field ? Number.parseFloat(getComputedStyle(el).fontSize) : undefined,
        inScroller: inScroller(el),
      });
    }
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const pos = getComputedStyle(el).position;
      if (pos !== "fixed" && pos !== "sticky") continue;
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > H) continue;
      // A fixed layer that is a full-screen dialog backdrop is a modal, not chrome: skip what covers the whole screen.
      if (r.width >= W - 1 && r.height >= H - 1) continue;
      boxes.push({ label: label(el), kind: "fixed", x: r.left, y: r.top, width: r.width, height: r.height });
    }
    return { boxes, scrollWidth: document.documentElement.scrollWidth, viewport: { width: W, height: H } };
  });
}

/**
 * How far down the page an element sits, in screen heights: 0 when it is fully on the first screen, else its top over
 * the screen height (1.0 = one full scroll). The page (and the shell's scrolling <main>) is first scrolled to the top.
 */
export async function scrollScreensTo(page: Page, selector: string): Promise<number | null> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    window.scrollTo(0, 0);
    for (const s of Array.from(document.querySelectorAll("main, [data-crm-scroll]"))) (s as HTMLElement).scrollTop = 0;
    const r = el.getBoundingClientRect();
    const H = window.innerHeight;
    if (r.top >= 0 && r.top + Math.min(r.height, H / 2) <= H) return 0;
    return Math.round((r.top / H) * 10) / 10;
  }, selector);
}
