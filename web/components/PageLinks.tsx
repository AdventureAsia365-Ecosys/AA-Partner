// web/components/PageLinks.tsx — AA-1334: Previous / Next of a list the server pages, as links (the client directory's
// pattern), with the page read out. Nothing when there is one page.
import Link from "next/link";
import { K, RADIUS, SPACE, TYPE } from "@/app/_kit";

const link: React.CSSProperties = {
  fontSize: TYPE.caption,
  padding: `${SPACE.sm} ${SPACE.md}`,
  borderRadius: RADIUS.pill,
  border: `1px solid ${K.line2}`,
  background: K.card,
  color: K.body,
  textDecoration: "none",
};

export function PageLinks({ page, pages, href, label, prev, next }: { page: number; pages: number; href: (page: number) => string; label: string; prev: string; next: string }) {
  if (pages <= 1) return null;
  return (
    <nav aria-label={label} data-testid="page-links" style={{ display: "flex", flexWrap: "wrap", gap: SPACE.md, alignItems: "center" }}>
      {page > 1 && (
        <Link href={href(Math.min(page - 1, pages))} style={link}>
          {prev}
        </Link>
      )}
      <span style={{ fontSize: TYPE.caption, color: K.muted }}>{label}</span>
      {page < pages && (
        <Link href={href(page + 1)} style={link}>
          {next}
        </Link>
      )}
    </nav>
  );
}
