import { Button as ZanaButton, type ButtonProps } from "@zana-ai/zcc-ui/button";
import type { Ref } from "react";
import { cn } from "../vendor/shared-ui/lib/utils";

const tones = {
  default: "primary",
  outline: "secondary",
  destructive: "danger",
  ghost: "ghost",
} as const;

// Keep the plugin's compact toolbar sizes while using the host's action styles.
export function Button({
  variant = "default",
  size,
  className,
  ...props
}: Omit<ButtonProps, "tone"> & {
  ref?: Ref<HTMLButtonElement>;
  variant?: keyof typeof tones;
  size?: "sm" | "icon" | "default";
}) {
  const tone = tones[variant];
  return (
    <ZanaButton
      {...props}
      tone={tone}
      className={cn(
        "btn tasks-button",
        tone !== "secondary" && tone,
        size === "icon" && "tasks-button-icon",
        className,
      )}
    />
  );
}
