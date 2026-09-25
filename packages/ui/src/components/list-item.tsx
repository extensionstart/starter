import type * as React from "react";
import { cn } from "../lib/cn";

interface ListItemProps {
  /** A 20px icon, or a 40px avatar. */
  leading?: React.ReactNode;
  headline: React.ReactNode;
  /** The second line; makes this a two-line item. */
  supporting?: React.ReactNode;
  /** Let the supporting text wrap to a second line (M3's three-line item) instead of truncating. */
  wrap?: boolean;
  /** An icon, text, or a button at the end. */
  trailing?: React.ReactNode;
  /** Makes the whole item a button, with M3's hover and pressed state layer. */
  onClick?: () => void;
  className?: string;
}

/**
 * An M3 list item (Expressive tokens): 56px for one line, 72px for two,
 * 16px side padding, 12px between the leading element, the text and the
 * trailing element, 20px leading icons or a 40px avatar. The headline is
 * body large (16/24) in foreground, the supporting text body medium (14/20)
 * in muted-foreground.
 */
function ListItem({ leading, headline, supporting, wrap = false, trailing, onClick, className }: ListItemProps) {
  const body = (
    <>
      {leading !== undefined && (
        <span className="flex shrink-0 items-center text-muted-foreground [&_svg]:size-5">{leading}</span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base text-foreground">{headline}</span>
        {supporting !== undefined && (
          <span className={cn("block text-sm text-muted-foreground", !wrap && "truncate")}>{supporting}</span>
        )}
      </span>
      {trailing !== undefined && <span className="flex shrink-0 items-center text-muted-foreground">{trailing}</span>}
    </>
  );
  const layout = cn(
    "flex w-full items-center gap-3 px-4 py-3 text-left",
    supporting !== undefined ? "min-h-18" : "min-h-14",
    className,
  );
  if (!onClick) return <div className={layout}>{body}</div>;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(layout, "state-layer focus-ring-inset relative cursor-pointer text-foreground")}
    >
      {body}
    </button>
  );
}

export { ListItem, type ListItemProps };
