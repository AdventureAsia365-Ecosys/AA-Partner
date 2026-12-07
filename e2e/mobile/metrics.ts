// e2e/mobile/metrics.ts — AA-1386 (CRM mobile Phase 0): what the phone measurement records per step, and the pure
// functions that turn raw boxes and timings into findings. The browser side (collect.ts) only gathers numbers; every
// rule lives here so e2e/unit/mobile-metrics.spec.ts can test it without a browser.
//
// Thresholds are the platform guidelines, not product policy: Apple HIG 44 x 44 pt, Android / Material 48 x 48 dp,
// WCAG 2.2 AA 2.5.8 at least 24 x 24 CSS px; iOS Safari zooms the page when a focused field's text is under 16 px.

/** One interactive element or text field seen on the screen (CSS px, viewport coordinates). */
export interface Box {
  /** A short, stable description: tag, data-testid or aria-label / text (truncated). Never a field's value. */
  label: string;
  kind: "target" | "field" | "fixed";
  x: number;
  y: number;
  width: number;
  height: number;
  /** Computed font size (fields only). */
  fontSize?: number;
  /** Inside an element that scrolls sideways on purpose (a table wrapper, a tab strip): not a page break. */
  inScroller?: boolean;
}

export interface LayoutAudit {
  viewportWidth: number;
  viewportHeight: number;
  /** document scrollWidth - viewport width (> 0 = the whole page scrolls sideways: a layout break). */
  pageOverflowX: number;
  /** Elements whose box leaves the viewport sideways outside a deliberate scroller. */
  overflowing: string[];
  targetsTotal: number;
  /** Below WCAG 2.2 AA 2.5.8 (24 px). */
  targetsUnder24: number;
  /** Below Apple's 44 pt (the iPhone rule). */
  targetsUnder44: number;
  /** Below Material's 48 dp (the Android rule). */
  targetsUnder48: number;
  smallTargets: string[];
  /** Text fields under 16 px: iOS zooms the page on focus. */
  zoomFields: string[];
  /** Fixed / sticky layers covering more than a quarter of the screen height. */
  tallFixed: string[];
}

const MAX_SAMPLES = 12;

function sample(list: string[]): string[] {
  return list.slice(0, MAX_SAMPLES);
}

function size(b: Box): string {
  return `${Math.round(b.width)}x${Math.round(b.height)}`;
}

/** The layout findings of one screen. Boxes of zero size (hidden) are ignored. */
export function auditBoxes(boxes: Box[], viewport: { width: number; height: number }, scrollWidth: number): LayoutAudit {
  const visible = boxes.filter((b) => b.width > 0 && b.height > 0);
  const targets = visible.filter((b) => b.kind === "target" || b.kind === "field");
  const small = (min: number) => targets.filter((b) => b.width < min || b.height < min);
  const overflowing = visible
    .filter((b) => !b.inScroller && (b.x + b.width > viewport.width + 1 || b.x < -1))
    .map((b) => `${b.label} (${Math.round(b.x)}..${Math.round(b.x + b.width)})`);
  return {
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    pageOverflowX: Math.max(0, Math.round(scrollWidth - viewport.width)),
    overflowing: sample(overflowing),
    targetsTotal: targets.length,
    targetsUnder24: small(24).length,
    targetsUnder44: small(44).length,
    targetsUnder48: small(48).length,
    smallTargets: sample(small(24).map((b) => `${b.label} ${size(b)}`)),
    zoomFields: sample(visible.filter((b) => b.kind === "field" && (b.fontSize ?? 16) < 16).map((b) => `${b.label} ${b.fontSize}px`)),
    tallFixed: sample(visible.filter((b) => b.kind === "fixed" && b.height > viewport.height / 4).map((b) => `${b.label} ${size(b)}`)),
  };
}

/** Timings of one step, from the page's own Performance APIs (null where the engine has no such entry). */
export interface Timings {
  /** Navigation: response start (time to first byte), DOM content loaded, load (ms from navigation start). */
  ttfb: number | null;
  domContentLoaded: number | null;
  load: number | null;
  fcp: number | null;
  /** Largest Contentful Paint (Chromium; WebKit lacks it). */
  lcp: number | null;
  /** The longest interaction (Event Timing, interactionId set) during the step: the INP proxy. */
  longestInteraction: number | null;
  /** Cumulative Layout Shift of the document so far. */
  cls: number | null;
  /** What the script itself saw: from the tap to the expected element visible (ms). Engine independent. */
  tapToReady: number | null;
}

export interface StepResult {
  device: string;
  flow: string;
  step: string;
  url: string;
  /** Taps the person needs from the flow's start to this step, included. */
  taps: number;
  /** How far the person scrolls to reach the step's target, in screen heights (0 = on the first screen). */
  scrollScreens: number | null;
  timings: Timings;
  layout: LayoutAudit | null;
  screenshot: string | null;
  note?: string;
}

export function median(values: number[]): number | null {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round(((v[mid - 1] + v[mid]) / 2) * 10) / 10;
}

function ms(n: number | null): string {
  return n === null ? "n/a" : `${Math.round(n)}`;
}

/**
 * Google's "good" Web Vitals lines (LCP 2.5 s, INP 200 ms, CLS 0.1). A step is flagged when it is over one; the
 * report shows the flags, the findings doc decides what they mean.
 */
export function vitalsFlags(t: Timings): string[] {
  const out: string[] = [];
  if (t.lcp !== null && t.lcp > 2500) out.push("LCP>2.5s");
  if (t.longestInteraction !== null && t.longestInteraction > 200) out.push("INP>200ms");
  if (t.cls !== null && t.cls > 0.1) out.push("CLS>0.1");
  return out;
}

export function layoutFlags(a: LayoutAudit | null): string[] {
  if (!a) return [];
  const out: string[] = [];
  if (a.pageOverflowX > 0) out.push(`page scrolls sideways ${a.pageOverflowX}px`);
  if (a.overflowing.length) out.push(`${a.overflowing.length} element(s) off-screen`);
  if (a.targetsUnder24) out.push(`${a.targetsUnder24} target(s) <24px`);
  if (a.zoomFields.length) out.push(`${a.zoomFields.length} field(s) zoom on iOS`);
  if (a.tallFixed.length) out.push(`${a.tallFixed.length} tall fixed layer(s)`);
  return out;
}

/** The Markdown summary of a run: one table per device, then the flow totals. */
export function summarise(
  steps: StepResult[],
  meta: { started: string; base: string; engine: Record<string, string> },
  baselines: Baselines | null = null,
): string {
  const lines: string[] = [];
  lines.push(`# CRM phone measurement`, "", `Run ${meta.started} against ${meta.base}.`, "");
  const devices = [...new Set(steps.map((s) => s.device))];
  for (const device of devices) {
    lines.push(`## ${device} (${meta.engine[device] ?? "?"})`, "");
    lines.push("| Flow | Step | Taps | Scroll (screens) | TTFB | FCP | LCP | Longest tap (INP proxy) | Tap to ready | CLS | Targets <24 / <44 / <48 of all | Flags |");
    lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (const s of steps.filter((x) => x.device === device)) {
      const t = s.timings;
      const a = s.layout;
      const targets = a ? `${a.targetsUnder24} / ${a.targetsUnder44} / ${a.targetsUnder48} of ${a.targetsTotal}` : "n/a";
      const flags = [...vitalsFlags(t), ...layoutFlags(a)].join("; ") || "-";
      const scroll = s.scrollScreens === null ? "n/a" : s.scrollScreens.toFixed(1);
      const cls = t.cls === null ? "n/a" : t.cls.toFixed(3);
      lines.push(
        `| ${s.flow} | ${s.step}${s.note ? ` (${s.note})` : ""} | ${s.taps} | ${scroll} | ${ms(t.ttfb)} | ${ms(t.fcp)} | ${ms(t.lcp)} | ${ms(t.longestInteraction)} | ${ms(t.tapToReady)} | ${cls} | ${targets} | ${flags} |`,
      );
    }
    lines.push("");
  }
  lines.push("## Flow totals", "", "| Device | Flow | Taps to finish | Median tap to ready (ms) |", "|---|---|---|---|");
  for (const device of devices) {
    const flows = [...new Set(steps.filter((s) => s.device === device).map((s) => s.flow))];
    for (const flow of flows) {
      const fs = steps.filter((s) => s.device === device && s.flow === flow);
      const taps = Math.max(...fs.map((s) => s.taps));
      const med = median(fs.map((s) => s.timings.tapToReady).filter((n): n is number => n !== null));
      lines.push(`| ${device} | ${flow} | ${taps} | ${ms(med)} |`);
    }
  }
  lines.push("");
  if (baselines) {
    lines.push("## Baselines (reports, last 90 days)", "");
    if (baselines.status !== 200) lines.push(`The report answered ${baselines.status} (the role cannot read reports).`, "");
    else {
      const v = (n: number | null, unit = "") => (n === null ? "no data" : `${n}${unit}`);
      lines.push(`- First reply, median: ${v(baselines.firstReplyMedianMin, " min")}`);
      lines.push(`- Conversations unanswered for 24 h: ${v(baselines.unanswered24h)}`);
      lines.push(`- Quiet leads: ${v(baselines.quietLeads)}`, "");
    }
  }
  return lines.join("\n");
}

/** The Phase 0 baselines read from GET /crm/v1/reports/summary (owner): numbers only, never a member or trip. */
export interface Baselines {
  status: number;
  period: "90d";
  firstReplyMedianMin: number | null;
  unanswered24h: number | null;
  quietLeads: number | null;
}

function numberOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function baselinesOf(status: number, body: unknown): Baselines {
  const out: Baselines = { status, period: "90d", firstReplyMedianMin: null, unanswered24h: null, quietLeads: null };
  if (!body || typeof body !== "object") return out;
  const b = body as { success?: { key?: unknown; value?: unknown }[]; team?: { unanswered_24h?: unknown } };
  const metric = (key: string) => numberOrNull((b.success ?? []).find((m) => m && m.key === key)?.value);
  out.firstReplyMedianMin = metric("first_reply_median");
  out.quietLeads = metric("quiet_leads");
  out.unanswered24h = numberOrNull(b.team?.unanswered_24h);
  return out;
}
