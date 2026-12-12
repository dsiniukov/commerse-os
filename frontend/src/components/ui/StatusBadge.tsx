import { dispatchLabel, orderStatusLabel, stockStatusLabel } from "../../lib/format";

const tones: Record<string, string> = {
  success: "bg-success/15 text-success",
  warning: "bg-warning/15 text-warning",
  danger: "bg-danger/15 text-danger",
  neutral: "bg-raised text-muted",
};

function toneFor(kind: string, value: string): string {
  if (kind === "order") {
    if (value === "CONFIRMED") return tones.success;
    if (value === "PENDING") return tones.warning;
    if (value === "REJECTED" || value === "FAILED") return tones.danger;
  }
  if (kind === "stock") {
    if (value === "in_stock") return tones.success;
    if (value === "low_stock") return tones.warning;
    if (value === "out_of_stock") return tones.danger;
    return tones.neutral;
  }
  if (kind === "dispatch") {
    if (value === "confirmed") return tones.success;
    if (value === "uncertain" || value === "not_dispatched") return tones.warning;
    if (value === "failed") return tones.danger;
  }
  return tones.neutral;
}

export function StatusBadge({
  kind,
  value,
  neutral = false,
}: {
  kind: "order" | "stock" | "dispatch";
  value: string;
  /** Render as history rather than as something that needs attention. */
  neutral?: boolean;
}) {
  const label =
    kind === "order"
      ? orderStatusLabel(value)
      : kind === "stock"
        ? stockStatusLabel(value)
        : dispatchLabel(value);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${neutral ? tones.neutral : toneFor(kind, value)}`}
    >
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}
