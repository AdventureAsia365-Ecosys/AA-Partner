"use client";
// web/components/assistant/LoadFailed.tsx — AA-704: the panel's file could not be loaded (offline, or a newer version was
// deployed while the page was open).
import { Button, Callout, Drawer, useT } from "@/app/_kit";
import { ASSISTANT_MESSAGES } from "@/lib/i18nAssistant";

export function LoadFailed({ onClose }: { onClose: () => void }) {
  const t = useT(ASSISTANT_MESSAGES);
  return (
    <Drawer open onClose={onClose} title={t("title")} testId="assistant-panel">
      <Callout tone="warning" role="alert" testId="assistant-load-failed"
        actions={<Button size="sm" onClick={() => window.location.reload()}>{t("reload")}</Button>}>
        {t("problem.load")}
      </Callout>
    </Drawer>
  );
}
