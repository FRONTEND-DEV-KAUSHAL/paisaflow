import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-pill border px-2.5 py-0.5 text-xs font-medium",
  {
    variants: {
      variant: {
        default: "border-transparent bg-signal/10 text-signal",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        // Two signals only: periwinkle for done, apricot for open, waiting or failed.
        success: "border-transparent bg-signal/10 text-signal",
        warning: "border-transparent bg-owed/10 text-owed",
        danger: "border-transparent bg-owed/10 text-owed",
        info: "border-transparent bg-light/[0.06] text-muted-foreground",
        outline: "text-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
