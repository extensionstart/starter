import { useId } from "react";
import type * as React from "react";
import { cn } from "../lib/cn";

export interface TextFieldProps extends Omit<React.ComponentProps<"input">, "placeholder"> {
  /** Rests inside the empty field and floats onto the outline on focus or once there is a value. */
  label: string;
}

/**
 * M3 outlined text field: 56px, extra-small corner (4px), a 1px outline that
 * turns 3px primary on focus, body-large text, and a label that floats onto
 * the outline (M3 never lets a placeholder stand in for one). The floated
 * label covers the outline with bg-background, the surface the field sits on.
 */
function TextField({ label, className, id, ...props }: TextFieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  return (
    <div className={cn("relative", className)}>
      <input
        id={inputId}
        placeholder=" "
        className="peer h-14 w-full rounded-sm border border-input bg-transparent px-4 text-base text-foreground transition-colors duration-150 ease-standard hover:border-foreground focus-visible:border-primary focus-visible:outline-2 focus-visible:-outline-offset-3 focus-visible:outline-primary disabled:pointer-events-none disabled:border-foreground/12 disabled:text-foreground/38"
        {...props}
      />
      <label
        htmlFor={inputId}
        className="pointer-events-none absolute start-3 top-7 -translate-y-1/2 bg-background px-1 text-base text-muted-foreground transition-all duration-150 ease-standard peer-focus:top-0 peer-focus:text-xs peer-focus:text-primary peer-[:not(:placeholder-shown)]:top-0 peer-[:not(:placeholder-shown)]:text-xs"
      >
        {label}
      </label>
    </div>
  );
}

export { TextField };
