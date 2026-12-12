import "@testing-library/jest-dom/vitest";

// jsdom implements HTMLDialogElement.open but not show(), showModal(), or close().
// This minimal stand-in toggles the open attribute and fires "close" so dialog code
// paths run in tests. It does not make the rest of the page inert or move focus;
// components that need a testable inert background set the inert attribute
// themselves, and focus behaviour is asserted against what the components do.
if (typeof HTMLDialogElement !== "undefined") {
  const proto = HTMLDialogElement.prototype;
  if (typeof proto.showModal !== "function") {
    proto.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
  }
  if (typeof proto.show !== "function") {
    proto.show = function show(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
  }
  if (typeof proto.close !== "function") {
    proto.close = function close(this: HTMLDialogElement) {
      if (!this.hasAttribute("open")) {
        return;
      }
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
  }
}
