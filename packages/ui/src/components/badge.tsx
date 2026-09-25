import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../lib/cn";

// A status label, 20px tall so it sits inside a 20px text line without
// pushing it (badges never grow the line they sit in). Tinted variants use a
// role pair, the tint and its foreground, with the foreground at 20% as the
// edge; the roles flip with the theme, so no variant needs a dark twin.
const badgeVariants = cva("inline-flex items-center gap-1 rounded-full border px-2 py-px text-xs font-medium", {
  variants: {
    variant: {
      default: "border-border bg-muted text-muted-foreground",
      success: "border-success-foreground/20 bg-success text-success-foreground",
      warning: "border-warning-foreground/20 bg-warning text-warning-foreground",
    },
  },
  defaultVariants: {
    variant: "default",
  },
});

export interface BadgeProps extends React.ComponentProps<"span">, VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant, className }))} {...props} />;
}

export { Badge };
