"use client";
// web/components/settings/SettingsSection.tsx — AA-1335: one section of a settings page: a titled card, its fields, its
// own result line and exactly one Save, always at the same place and in the same look. One section = one API call, so a
// save never half succeeds. `actions` holds what is not a save (Stop using, Add instalment). New pages use the
// kit's SettingsSection with useKitForm and the page's one Save (AA-1238: Team, Mailbox).
import { Button, K, SPACE, TYPE, useHydrated } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";

export type SectionMessage = { tone: "danger" | "success"; text: string } | null;

export function SectionResult({ message }: { message: SectionMessage }) {
  if (!message) return null;
  const danger = message.tone === "danger";
  return (
    <p role={danger ? "alert" : "status"} style={{ margin: 0, fontSize: TYPE.small, color: danger ? K.danger : K.success, overflowWrap: "anywhere" }}>
      {message.text}
    </p>
  );
}

export function SettingsSection({ title, help, testId, saveLabel, saveTestId, busy, disabled = false, message, onSave, actions, footer, children }: {
  title: string;
  help?: string;
  testId: string;
  saveLabel: string;
  saveTestId?: string;
  busy: boolean;
  /** The save has nothing to send or cannot run. */
  disabled?: boolean;
  message: SectionMessage;
  onSave: (form: HTMLFormElement) => void | Promise<void>;
  /** Buttons beside Save that are not a save. */
  actions?: React.ReactNode;
  /** Read-only lines under the Save. */
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const hydrated = useHydrated();
  return (
    <Panel title={title} testId={testId}>
      <form
        data-hydrated={hydrated ? "true" : undefined}
        style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: SPACE.md }}
        onSubmit={(e) => {
          e.preventDefault();
          void onSave(e.currentTarget);
        }}
      >
        {help && <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{help}</p>}
        {children}
        <SectionResult message={message} />
        <div style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap" }}>
          <Button type="submit" size="sm" variant="primary" disabled={!hydrated || busy || disabled} testId={saveTestId ?? `${testId}-save`}>
            {saveLabel}
          </Button>
          {actions}
        </div>
        {footer}
      </form>
    </Panel>
  );
}
