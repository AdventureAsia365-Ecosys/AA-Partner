// web/app/(crm)/settings/tags/page.tsx — Settings > Tags (AA-960, card CRM-29b; crm-061): the agency's trip and client
// tags with their use counts and the app's system tags. Every role reads it; only the owner renames, archives or
// deletes a tag (the API refuses the others); any member adds a new tag from a trip or a client. AA-1240: other roles
// read it under the kit lock note (the list already hides the owner's actions: can_manage).
import { ErrorState, RoleGate } from "@/app/_kit";
import { TagsSettings } from "@/components/tags/TagsSettings";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import { serverContext } from "@/lib/serverContext";
import type { TagVocabulary } from "@/lib/tags";

export const dynamic = "force-dynamic";

export default async function TagsSettingsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const view = await crmCall<TagVocabulary>(ctx.cfg, session, "GET", "tags");
  return (
    <SettingsPage testId="crm-tags-settings" title={t(ctx.lang, "tag.settings.title")} subtitle={t(ctx.lang, "tag.settings.subtitle")}>
      {view.ok ? (
        <RoleGate allowed={ctx.role === "owner"} role={t(ctx.lang, "roleGate.agencyOwner")} fields="live" testId="tags-gate">
          <TagsSettings initial={view.data} lang={ctx.lang} />
        </RoleGate>
      ) : (
        <ErrorState message={t(ctx.lang, "error.api")} />
      )}
    </SettingsPage>
  );
}
