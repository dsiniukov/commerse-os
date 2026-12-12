import { useEffectEvent, useId, useLayoutEffect, useRef, type ReactNode } from "react";

import { restoreFocus } from "./focus";

export function Dialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const requestClose = useEffectEvent(() => onClose());

  useLayoutEffect(() => {
    const node = ref.current;
    if (!open || !node) {
      return;
    }
    // showModal() makes the rest of the page inert and traps focus. Remember the opener
    // so closing returns focus to it instead of leaving it on <body>.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!node.open) {
      node.showModal();
    }
    function onCancel(event: Event) {
      event.preventDefault();
      requestClose();
    }
    node.addEventListener("cancel", onCancel);
    return () => {
      node.removeEventListener("cancel", onCancel);
      if (node.open) {
        node.close();
      }
      restoreFocus(opener);
    };
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <dialog ref={ref} aria-labelledby={titleId} className="w-full max-w-lg">
      <div className="max-h-[80vh] overflow-y-auto p-6">
        <h2 id={titleId} className="text-base font-semibold" tabIndex={-1}>
          {title}
        </h2>
        <div className="mt-4">{children}</div>
      </div>
    </dialog>
  );
}
