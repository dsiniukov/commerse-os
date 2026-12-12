import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";

import { ToastContext, type ToastOptions, type ToastTone } from "./useToast";

type Toast = { id: number; message: string; tone: ToastTone };

const toneClass: Record<ToastTone, string> = {
  info: "border-line",
  success: "border-success/50",
  warning: "border-warning/50",
  error: "border-danger/70",
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);
  const push = useCallback((message: string, options: ToastOptions = {}) => {
    nextId.current += 1;
    const id = nextId.current;
    const tone = options.tone ?? "info";
    setToasts((current) => [...current, { id, message, tone }]);
    window.setTimeout(
      () => {
        setToasts((current) => current.filter((toast) => toast.id !== id));
      },
      tone === "error" ? 8000 : 4000,
    );
  }, []);
  const value = useMemo(() => push, [push]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2" aria-live="polite">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            data-cy="toast"
            data-tone={toast.tone}
            role={toast.tone === "error" ? "alert" : undefined}
            className={`motion-enter pointer-events-auto rounded-[12px] border bg-raised px-4 py-3 text-sm shadow-lg ${toneClass[toast.tone]}`}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
