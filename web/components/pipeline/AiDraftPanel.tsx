"use client";
// web/components/pipeline/AiDraftPanel.tsx — "AI draft" on the trip workspace (AA-1027 slice F3, gap CRM-4; design v3
// M14, R39 "AI drafts, humans send", A-21). A card with the Draft action; the action opens the kit Drawer: the kind
// (reply / follow-up), the client's message, an optional instruction, then the draft with the kit AiNotice (staff
// variant, AA-1033) under it, an optional feedback code and Copy and accept / Discard. Accepting sends nothing: the
// draft is copied for the member to paste into a message, check and send. The action is disabled, with the reason,
// when the agency's plan has no AI assistant (the API answers 403 feature_not_allowed) or AI is switched off.
// Calls go through the BFF allow-list (lib/bff.ts): POST trips/{id}/ai/draft, POST ai/drafts/{id}/accept|discard.
// AA-965 (R41): an optional voice of the agency (GET ai/voices) shapes the draft's tone.
import Link from "next/link";
import { useRef, useState } from "react";
import { AiNotice, Badge, Button, Drawer, Field, Input, K, Select, SegmentedControl, Textarea, useHydrated } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { DraftVoicePicker } from "@/components/pipeline/DraftVoicePicker";
import { testModeNote, type AiSettings } from "@/lib/ai";
import {
  DRAFT_KINDS,
  FEEDBACK_CODES,
  MAX_INSTRUCTION,
  MAX_TEXT,
  draftAvailability,
  draftBody,
  draftErrorKey,
  draftInputError,
  fallbackKey,
  upgradeOffered,
  unavailableKey,
  type DraftDecision,
  type DraftKind,
  type DraftResult,
  type FeedbackCode,
} from "@/lib/aiDraft";
import { useUnsavedClose } from "@/components/useUnsavedClose";
import { bffSend } from "@/lib/bffClient";
import { planUpgradeHref } from "@/lib/ai";
import { t, type Lang, type MessageKey } from "@/lib/i18n";

type Done = { decision: "accepted" | "discarded"; copied: boolean };

const note: React.CSSProperties = { margin: 0, fontSize: 13, color: K.muted, overflowWrap: "anywhere" };

export function AiDraftPanel({
  tripId,
  settings,
  isOwner,
  lang,
}: {
  tripId: string;
  /** GET settings/ai, or null when it could not be read. */
  settings: AiSettings | null;
  isOwner: boolean;
  lang: Lang;
}) {
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  const state = draftAvailability(settings);
  const testNote = testModeNote(settings);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<DraftKind>("reply");
  const [text, setText] = useState("");
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftResult | null>(null);
  const [feedback, setFeedback] = useState<FeedbackCode | "">("");
  const [done, setDone] = useState<Done | null>(null);
  const [voice, setVoice] = useState(""); // AA-965 R41: the chosen voice (DraftVoicePicker)

  // AA-1238: closing asks while a draft is not decided on (a paid run nobody can get back), while one is being written,
  // and for a message or an instruction typed since the last decision. `used` is the text of the last decided draft.
  const [used, setUsed] = useState({ text: "", instruction: "" });
  const usable = draft && draft.outcome === "ok" && draft.text != null;
  const changed = Boolean(usable && !done) || text !== used.text || instruction !== used.instruction;
  const { ifClean, unsavedDialog } = useUnsavedClose(changed, { saving: busy && draft !== null, open });
  const run = useRef(0); // a draft that arrives after the drawer closed is not shown for the next message

  /** Nothing of this message or its draft stays for the next one opened. */
  const close = () =>
    ifClean(() => {
      run.current += 1;
      reset();
      setText("");
      setInstruction("");
      setUsed({ text: "", instruction: "" });
      setBusy(false);
      setOpen(false);
    });

  function reset() {
    setDraft(null);
    setFeedback("");
    setDone(null);
    setError(null);
  }

  async function write(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const invalid = draftInputError(text, instruction);
    if (invalid) {
      setError(tr(invalid));
      return;
    }
    setBusy(true);
    reset();
    const body = draftBody(kind, text, instruction, voice);
    const turn = ++run.current;
    const res = await bffSend<DraftResult>("POST", `trips/${tripId}/ai/draft`, body, { renew: true });
    if (turn !== run.current) return;
    setBusy(false);
    if (!res.ok) {
      if (!res.redirecting) setError(tr(draftErrorKey(res.detail)));
      return;
    }
    setDraft(res.data);
  }

  async function decide(action: "accept" | "discard") {
    if (!draft?.ai_draft_id) return;
    const turn = run.current;
    let copied = false;
    if (action === "accept" && draft.text) {
      try {
        await navigator.clipboard.writeText(draft.text);
        copied = true;
      } catch {
        copied = false; // the browser refused the clipboard: the member selects the text instead
      }
    }
    setBusy(true);
    setError(null);
    const res = await bffSend<DraftDecision>(
      "POST",
      `ai/drafts/${draft.ai_draft_id}/${action}`,
      feedback ? { feedback_code: feedback } : {},
      { renew: true },
    );
    if (turn !== run.current) return;
    setBusy(false);
    if (!res.ok) {
      if (!res.redirecting) setError(tr(draftErrorKey(res.detail)));
      return;
    }
    setDone({ decision: res.data.decision, copied });
    setUsed({ text, instruction });
  }

  return (
    <Panel title={tr("aiDraft.title")} testId="ai-draft">
      <div
        data-hydrated={hydrated ? "true" : undefined}
        data-state={state}
        style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", minWidth: 0 }}
      >
        <div style={{ display: "grid", gap: 4, flex: "1 1 260px", minWidth: 0 }}>
          <p style={note}>{tr("aiDraft.intro")}</p>
          {state !== "ready" && (
            <p data-testid="ai-draft-unavailable" style={{ ...note, color: K.body }}>
              {tr(unavailableKey(state, isOwner))}
              {state === "off" && isOwner && (
                <>
                  {" "}
                  <Link href="/settings/ai" style={{ color: K.accent }}>
                    {tr("aiDraft.settingsLink")}
                  </Link>
                </>
              )}
            </p>
          )}
        </div>
        <Button
          variant="secondary"
          size="sm"
          testId="ai-draft-open"
          disabled={state !== "ready"}
          onClick={() => {
            reset();
            setOpen(true);
          }}
        >
          {tr("aiDraft.open")}
        </Button>
      </div>
      <Drawer open={open} onClose={close} title={tr("aiDraft.title")} width={560}>
        <div data-testid="ai-draft-drawer" style={{ display: "grid", gap: 14, minWidth: 0 }}>
          {testNote && (
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }} data-testid="ai-draft-test-mode">
              <Badge tone="info">{tr("ai.testMode")}</Badge>
              <span style={{ fontSize: 12.5, color: K.muted }}>
                {tr(testNote === "free" ? "aiDraft.testMode" : "aiDraft.testModeScrub")}
              </span>
            </div>
          )}
          <form onSubmit={write} style={{ display: "grid", gap: 12, minWidth: 0 }} data-testid="ai-draft-form">
            <SegmentedControl<DraftKind>
              label={tr("aiDraft.kind")}
              value={kind}
              onChange={setKind}
              options={DRAFT_KINDS.map((k) => ({ value: k, label: tr(`aiDraft.kind.${k}`) }))}
            />
            <Field label={tr("aiDraft.text")} hint={tr("aiDraft.textHelp")} required>
              <Textarea rows={6} maxLength={MAX_TEXT} value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
            <Field label={tr("aiDraft.instruction")} hint={tr("aiDraft.instructionHelp")}>
              <Input maxLength={MAX_INSTRUCTION} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
            </Field>
            <DraftVoicePicker open={open} value={voice} onChange={setVoice} lang={lang} />
            <div>
              <Button type="submit" variant="primary" disabled={busy} testId="ai-draft-write">
                {busy && !draft ? tr("aiDraft.writing") : draft ? tr("aiDraft.another") : tr("aiDraft.write")}
              </Button>
            </div>
          </form>
          {error && (
            <p role="alert" style={{ margin: 0, fontSize: 13, color: K.danger, overflowWrap: "anywhere" }}>
              {error}
            </p>
          )}
          {draft && !usable && <DraftFallback draft={draft} tr={tr} />}
          {usable && (
            <section data-testid="ai-draft-result" style={{ display: "grid", gap: 8, minWidth: 0 }}>
              <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600, color: K.ink }}>{tr("aiDraft.result")}</h3>
              {/* AA-1040: machine-readable mark of the model's text (EU AI Act Art. 50(2)), next to the staff notice. */}
              <div
                data-testid="ai-draft-text"
                data-ai-generated="true"
                data-ai-generator={draft.ai?.generator ?? undefined}
                data-ai-generated-at={draft.ai?.generated_at ?? draft.drafted_at}
                style={{
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                  fontSize: 14,
                  lineHeight: 1.55,
                  color: K.body,
                  background: K.bg,
                  border: `1px solid ${K.line}`,
                  borderRadius: 8,
                  padding: "10px 12px",
                }}
              >
                {draft.text}
              </div>
              <AiNotice lang={lang} />
              {done ? (
                <p role="status" data-testid="ai-draft-done" data-decision={done.decision} style={{ ...note, color: K.body }}>
                  {tr(done.decision === "discarded" ? "aiDraft.discarded" : done.copied ? "aiDraft.accepted" : "aiDraft.acceptedNoCopy")}
                </p>
              ) : (
                <>
                  <Field label={tr("aiDraft.feedback")}>
                    <Select
                      value={feedback}
                      onChange={(e) => setFeedback(e.target.value as FeedbackCode | "")}
                      options={[
                        { value: "", label: tr("aiDraft.feedback.none") },
                        ...FEEDBACK_CODES.map((code) => ({ value: code, label: tr(`aiDraft.feedback.${code}`) })),
                      ]}
                    />
                  </Field>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <Button variant="primary" disabled={busy} onClick={() => decide("accept")} testId="ai-draft-accept">
                      {tr("aiDraft.accept")}
                    </Button>
                    <Button variant="ghost" disabled={busy} onClick={() => decide("discard")} testId="ai-draft-discard">
                      {tr("aiDraft.discard")}
                    </Button>
                  </div>
                </>
              )}
            </section>
          )}
        </div>
      </Drawer>
      {unsavedDialog}
    </Panel>
  );
}

/** A draft the gateway did not write: the reason, and (AA-1126 L3) the Upgrade link when the agency's own plan budget
 *  is used up. */
function DraftFallback({ draft, tr }: { draft: DraftResult; tr: (key: string) => string }) {
  return (
    <p role="status" data-testid="ai-draft-fallback" style={{ margin: 0, fontSize: 13, color: K.amber }}>
      {tr(fallbackKey(draft))}
      {upgradeOffered(draft) && (
        <>
          {" "}
          <a href={planUpgradeHref()} data-testid="ai-draft-upgrade" style={{ fontWeight: 600 }}>
            {tr("aiDraft.upgrade")}
          </a>
        </>
      )}
    </p>
  );
}
