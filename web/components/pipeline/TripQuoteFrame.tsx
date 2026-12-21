// web/components/pipeline/TripQuoteFrame.tsx — AA-1329: the trip page's Quote tab as a frame. Two sections with their
// empty states (the tour the quote is built on, its price: agency net and client price) above the trip's proposals
// (the existing Proposal card, passed in as children). The tour picker and the agency net fill these sections in a
// later slice; until then they say what will show there.
import type { ReactNode } from "react";
import { EmptyState, K, Section, SPACE, TYPE } from "@/app/_kit";
import { t, type Lang } from "@/lib/i18n";

export function TripQuoteFrame({ lang, fromAaTour, children }: { lang: Lang; fromAaTour: boolean; children?: ReactNode }) {
  return (
    <div data-testid="trip-quote" style={{ display: "grid", gap: SPACE.md, minWidth: 0 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))", gap: SPACE.md, alignItems: "start" }}>
        <Section title={t(lang, "quoteFrame.tourTitle")} testId="trip-quote-tour">
          <EmptyState title={t(lang, "quoteFrame.tourEmpty")} description={t(lang, "quoteFrame.tourEmptyHint")} />
          {fromAaTour && (
            <p data-testid="trip-quote-tour-source" style={{ margin: 0, fontSize: TYPE.caption, color: K.muted, textAlign: "center" }}>
              {t(lang, "quoteFrame.tourFromSource")}
            </p>
          )}
        </Section>
        <Section title={t(lang, "quoteFrame.priceTitle")} testId="trip-quote-price">
          <EmptyState title={t(lang, "quoteFrame.priceEmpty")} description={t(lang, "quoteFrame.priceEmptyHint")} />
        </Section>
      </div>
      {children}
    </div>
  );
}
