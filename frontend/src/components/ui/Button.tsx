import type { ButtonHTMLAttributes } from "react";

const variants = {
  primary: "bg-primary text-white hover:bg-blue-500",
  secondary: "border border-line bg-raised text-ink hover:bg-surface",
  danger: "border border-danger/40 bg-danger/10 text-danger hover:bg-danger/20",
  ghost: "text-muted hover:bg-raised hover:text-ink",
} as const;

export function Button({
  variant = "secondary",
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants }) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-[8px] px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${variants[variant]} ${className}`}
      {...props}
    />
  );
}
