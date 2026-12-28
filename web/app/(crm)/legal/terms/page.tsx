// web/app/(crm)/legal/terms/page.tsx — AA-1033: the CRM terms of use (draft). Today it holds one section, "AI-generated
// content" (id "ai", linked from Settings > AI and the shell footer), modelled on the Content studio terms §3
// (portal/app/terms/page.tsx): AI drafts can contain mistakes, a draft is for information, a person in the agency
// reviews and sends it, and the confirmed quote and booking terms are what binds. Plain, honest text; it does not claim
// to exclude liability, and the final legal wording is reviewed by counsel later. Strings: lib/i18nTerms.ts (EN + VI).
// Path /legal/terms, not /terms: on the agency host the ALB sends /terms to the Content studio (lib/legal.ts).
// AA-820 (S266): the section summarises the AI Schedule v1.0; the providers' usage policies (lib/aiTerms.ts, the same
// list as the Content studio terms) are linked under the "terms.ai.policies" bullet.
// AA-1346: the layout is the kit LegalDocument; the section opens with the CRM's AI features from the AI Use Register
// (lib/legal/aiUse.ts), and the bullets follow it unchanged.
import { LegalAiFacts, LegalDocument, LegalSection } from "@/app/_kit/core/LegalDocument";
import { PageTitle } from "@/components/PageTitle";
import { AI_PROVIDER_POLICIES } from "@/lib/aiTerms";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import { AI_TERMS, AI_TERMS_BRIEF } from "@/lib/i18nTerms";
import { aiUse } from "@/lib/legal/aiUse";

export default async function TermsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { lang } = ctx;
  return (
    // One column under the shell's page title: the document keeps the title's left edge instead of centring itself.
    <div style={{ maxWidth: 720 }}>
      <PageTitle title={t(lang, "terms.title")} subtitle={t(lang, "terms.subtitle")} />
      <LegalDocument
        lang={lang}
        testId="crm-terms"
        meta={t(lang, "terms.meta")}
        inBrief={AI_TERMS_BRIEF.map(({ key }) => ({ section: "ai", text: t(lang, key) }))}
        stickyTop="72px"
        footer={<p>{t(lang, "terms.more")}</p>}
      >
        <LegalSection id="ai" title={`1. ${t(lang, "terms.ai.title")}`}>
          <LegalAiFacts facts={aiUse(["crm"], lang)} lang={lang} />
          <ul data-testid="terms-ai">
            {AI_TERMS.map((key) => (
              <li key={key}>
                {t(lang, key)}
                {key === "terms.ai.policies" ? (
                  <ul data-testid="terms-ai-policies">
                    {AI_PROVIDER_POLICIES.map((policy) => (
                      <li key={policy.href}>
                        <a href={policy.href} target="_blank" rel="noopener noreferrer">{policy.name}</a>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </LegalSection>
      </LegalDocument>
    </div>
  );
}
