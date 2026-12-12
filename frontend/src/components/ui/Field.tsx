import type { ReactNode } from "react";

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <label className="block text-sm">
      <span className="font-medium">{label}</span>
      {hint ? <span className="mt-1 block text-xs text-muted">{hint}</span> : null}
      <div className="mt-2">{children}</div>
      {error ? <span className="mt-1 block text-xs text-danger">{error}</span> : null}
    </label>
  );
}

export const controlBaseClass =
  "rounded-[8px] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-muted";

export const controlClass = `w-full ${controlBaseClass}`;

/** Toolbar filters fill a narrow row but size to their content on wider screens. */
export const filterControlClass = `w-full min-[768px]:w-auto ${controlBaseClass}`;
