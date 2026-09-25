import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../lib/cn";

/**
 * M3 common buttons with a label-large label (14/20, medium), the M3 state
 * layer, and the 3px focus ring. Variants: default fills with the brand
 * role and its brand-foreground label (the palette's button color);
 * outline has a border edge and a muted-foreground label; ghost is a text
 * button in primary; danger fills with destructive. Sizes are M3's XS (sm,
 * 32px) and S (default, 40px); icon is the 40px icon button; icons inside
 * are 20px. Round by default; square (12px) for a button that carries its
 * own edge, like the inline usage line.
 */
const buttonVariants = cva(
  "state-layer focus-ring relative inline-flex cursor-pointer items-center justify-center gap-2 text-sm leading-5 font-medium whitespace-nowrap select-none transition-colors duration-150 ease-standard disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-brand text-brand-foreground disabled:bg-foreground/10 disabled:text-foreground/38",
        outline: "border border-border text-muted-foreground disabled:border-foreground/12 disabled:text-foreground/38",
        ghost: "text-primary disabled:text-foreground/38",
        danger: "bg-destructive text-destructive-foreground disabled:bg-foreground/10 disabled:text-foreground/38",
      },
      size: {
        default: "h-10 px-4",
        sm: "h-8 px-3",
        icon: "size-10",
      },
      shape: {
        round: "rounded-full",
        square: "rounded-xl",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
      shape: "round",
    },
  },
);

export interface ButtonProps extends React.ComponentProps<"button">, VariantProps<typeof buttonVariants> {}

function Button({ className, variant, size, shape, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonVariants({ variant, size, shape, className }))} {...props} />;
}

export { Button };
