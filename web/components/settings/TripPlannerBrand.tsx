"use client";
// web/components/settings/TripPlannerBrand.tsx — AA-1486: the agency's own logo and introduction on the planner's start
// page, inside the "Look and language" section (TripPlannerModuleView.tsx) of the CRM page and of the Content studio
// page. Each is its own form with its own Save, busy and message state: saving the colours sends neither of them.
// The limits are the CIS settings in force (module.limits); CIS checks again and decides the type from the file's
// bytes. An older CIS sends no limits: the two are then "not available yet", not an error.
import { useContext, useEffect, useRef, useState } from "react";
import { Button, Field, K, RADIUS, SPACE, Textarea, TYPE, undoableToast, useHydrated, useToast } from "@/app/_kit";
import { Message, type Msg, SendContext } from "@/components/settings/tripPlannerShared";
import { useUnsaved } from "@/components/settings/UnsavedGuard";
import { toBase64 } from "@/lib/clients";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  introLength,
  introToSend,
  LOGO_ACCEPT,
  logoFileProblem,
  type PlannerLimits,
  type PlannerLogo,
  refusalKey,
  type TripPlannerModule,
} from "@/lib/tripPlannerModule";

type Saved = { module: TripPlannerModule };
type EditorProps = { site: TripPlannerModule; limits: PlannerLimits; owner: boolean; lang: Lang; onSaved: () => void };

const note = { margin: 0, fontSize: TYPE.caption, color: K.muted } as const;

export function BrandEditors({ site, owner, lang, onSaved }: Omit<EditorProps, "limits">) {
  if (!site.limits) {
    return <p style={note} data-testid="tp-brand-unavailable">{t(lang, "tp.brand.unavailable")}</p>;
  }
  const shared = { site, limits: site.limits, owner, lang, onSaved };
  return (
    <>
      <LogoEditor {...shared} />
      <IntroEditor {...shared} />
    </>
  );
}

/** The logo as a traveller sees it: on a light plate in both themes, so a dark transparent logo stays readable. */
function LogoPreview({ logo, lang }: { logo: PlannerLogo | null; lang: Lang }) {
  if (!logo) return <p style={note} data-testid="tp-logo-none">{t(lang, "tp.logo.none")}</p>;
  return (
    <span style={{ justifySelf: "start", padding: SPACE.md, borderRadius: RADIUS.md, border: `1px solid ${K.line}`,
                   background: "white" /* the start page's plate is white in both themes */ }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- the photos CDN's own WebP, already sized */}
      <img src={logo.url} width={logo.width} height={logo.height} alt={t(lang, "tp.logo.alt")} data-testid="tp-logo-image"
           style={{ display: "block", height: 48, width: "auto", maxWidth: 200, objectFit: "contain" }} />
    </span>
  );
}

function useLogo({ site, lang, onSaved, limits }: EditorProps) {
  const send = useContext(SendContext);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [removed, setRemoved] = useState(false);
  // The logo CIS answered, shown until the page's own refresh brings a newer module.
  const [answer, setAnswer] = useState<{ on: TripPlannerModule; logo: PlannerLogo | null } | null>(null);
  // The removal waiting for its undo toast: a new file or an undo takes it back, a newer removal replaces it.
  const removal = useRef<object | null>(null);
  const stored = answer?.on === site ? answer.logo : (site.logo ?? null);
  // The module on screen now: a removal is sent seconds after its click, and another save may have refreshed the page.
  const latest = useRef(site);
  useEffect(() => { latest.current = site; }, [site]);

  async function change(method: "PUT" | "DELETE", body?: unknown): Promise<string | null> {
    setBusy(true);
    const res = await send<Saved>(method, "trip-planner/logo", body);
    setBusy(false);
    if (!res.ok) return res.redirecting ? null : t(lang, refusalKey(res.detail));
    setAnswer({ on: latest.current, logo: res.data.module.logo ?? null });
    onSaved();
    return null;
  }

  async function upload(file: File) {
    const problem = logoFileProblem(file, limits);
    if (problem) {
      setMsg({ tone: "danger", text: t(lang, problem) });
      return;
    }
    setMsg(null);
    const bytes = await file.arrayBuffer().catch(() => null);
    if (!bytes) {
      setMsg({ tone: "danger", text: t(lang, "tp.err.logo_unreadable") });
      return;
    }
    removal.current = null;
    setRemoved(false);
    const refused = await change("PUT", { image_base64: toBase64(new Uint8Array(bytes)) });
    setMsg(refused ? { tone: "danger", text: refused } : { tone: "success", text: t(lang, "tp.look.saved") });
  }

  function remove() {
    const mine = {};
    removal.current = mine;
    setMsg(null);
    setRemoved(true);
    undoableToast(toast, t(lang, "tp.logo.removed"), {
      undoLabel: t(lang, "confirm.undo"),
      onUndo: () => {
        if (removal.current !== mine) return;
        removal.current = null;
        setRemoved(false);
      },
      onCommit: async () => {
        if (removal.current !== mine) return;
        removal.current = null;
        const refused = await change("DELETE");
        setRemoved(false);
        // A toast, not the form's line: the person may have left the page by now.
        if (refused) toast.error(refused);
      },
    });
  }

  return { busy, msg, logo: removed ? null : stored, upload, remove };
}

function LogoEditor(props: EditorProps) {
  const { owner, lang, limits } = props;
  const hydrated = useHydrated();
  const input = useRef<HTMLInputElement>(null);
  const { busy, msg, logo, upload, remove } = useLogo(props);
  const label: MessageKey = busy ? "tp.saving" : logo ? "tp.logo.replace" : "tp.logo.choose";
  return (
    <Field label={t(lang, "tp.logo.label")} as="div"
           hint={fmt(t(lang, "tp.logo.hint"), { kb: limits.logo_max_kb, side: limits.logo_max_side_px })}>
      <div style={{ display: "grid", gap: SPACE.sm }} data-testid="tp-logo">
        <LogoPreview logo={logo} lang={lang} />
        {owner && (
          <span style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap" }}>
            <input ref={input} type="file" accept={LOGO_ACCEPT} hidden data-testid="tp-logo-file" aria-label={t(lang, "tp.logo.label")}
                   onChange={(e) => {
                     const file = e.target.files?.[0];
                     e.target.value = ""; // the same file can be chosen again after a refusal
                     if (file) void upload(file);
                   }} />
            <Button variant="secondary" size="sm" disabled={!hydrated || busy} testId="tp-logo-choose"
                    onClick={() => input.current?.click()}>
              {t(lang, label)}
            </Button>
            {logo && (
              <Button variant="secondary" size="sm" disabled={!hydrated || busy} testId="tp-logo-remove" onClick={remove}>
                {t(lang, "tp.logo.remove")}
              </Button>
            )}
          </span>
        )}
        <Message msg={msg} testId="tp-logo-message" />
      </div>
    </Field>
  );
}

function IntroEditor({ site, limits, owner, lang, onSaved }: EditorProps) {
  const hydrated = useHydrated();
  const send = useContext(SendContext);
  const [text, setText] = useState(site.intro_text ?? "");
  const { markSaved } = useUnsaved(text);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const length = introLength(text);
  const over = length > limits.intro_max_chars;

  async function save() {
    setBusy(true);
    setMsg(null);
    const res = await send<Saved>("PUT", "trip-planner/intro", { intro_text: introToSend(text) });
    setBusy(false);
    if (!res.ok) {
      if (!res.redirecting) setMsg({ tone: "danger", text: t(lang, refusalKey(res.detail)) });
      return;
    }
    const stored = res.data.module.intro_text ?? "";
    setText(stored);
    markSaved(stored);
    setMsg({ tone: "success", text: t(lang, "tp.look.saved") });
    onSaved();
  }

  return (
    <div style={{ display: "grid", gap: SPACE.sm }} data-testid="tp-intro">
      <Field label={t(lang, "tp.intro.label")} hint={t(lang, "tp.intro.hint")}
             error={over ? t(lang, "tp.err.intro_too_long") : undefined}>
        <Textarea value={text} disabled={!owner || busy} data-testid="tp-intro-text"
                  onChange={(e) => { setText(e.target.value); setMsg(null); }} />
      </Field>
      <p style={{ ...note, color: over ? K.danger : K.muted }} data-testid="tp-intro-count">
        {fmt(t(lang, "tp.intro.count"), { n: length, max: limits.intro_max_chars })}
      </p>
      {owner && (
        <span>
          <Button variant="primary" size="sm" disabled={!hydrated || busy || over} testId="tp-intro-save"
                  onClick={() => void save()}>
            {t(lang, busy ? "tp.saving" : "tp.intro.save")}
          </Button>
        </span>
      )}
      <Message msg={msg} testId="tp-intro-message" />
    </div>
  );
}
