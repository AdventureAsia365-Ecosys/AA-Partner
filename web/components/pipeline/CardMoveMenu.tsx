"use client";
// web/components/pipeline/CardMoveMenu.tsx — AA-1331 (WCAG 2.5.7): the Move menu of one trip on the board and in the
// List view, the way to move a card without dragging it. One item per stage the trip may go to (MOVES); cancelling has
// its own flow on the trip page. It sits beside the card's link, never inside it.
import { useRef } from "react";
import { RowMenu } from "@/app/_kit";
import { fmt, type Lang, t } from "@/lib/i18n";
import { MOVES, stageLabel, type Card, type Stage } from "@/lib/pipeline";

export function CardMoveMenu({ card, lang, onMove }: { card: Card; lang: Lang; onMove: (card: Card, to: Stage) => void }) {
  const box = useRef<HTMLSpanElement>(null);
  const items = MOVES[card.stage]
    .filter((to) => to !== "cancelled")
    .map((to) => ({
      label: fmt(t(lang, "trip.moveTo"), { stage: stageLabel(lang, to) }),
      onSelect: () => {
        // The item leaves with the menu: the trigger holds the focus until the card is in its new place.
        box.current?.querySelector("button")?.focus();
        onMove(card, to);
      },
    }));
  return (
    <span ref={box} data-trip-menu={card.trip_id} style={{ display: "inline-flex" }}>
      <RowMenu items={items} label={fmt(t(lang, "pipeline.moveTrip"), { title: card.title })} testId="trip-move" />
    </span>
  );
}
