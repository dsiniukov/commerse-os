import { createContext, useContext } from "react";

export type ToastTone = "info" | "success" | "warning" | "error";

export type ToastOptions = { tone?: ToastTone };

export type PushToast = (message: string, options?: ToastOptions) => void;

export const ToastContext = createContext<PushToast>(() => undefined);

export function useToast() {
  return useContext(ToastContext);
}
