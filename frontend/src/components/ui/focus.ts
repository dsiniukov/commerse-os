/** Moves focus back to where it was before a modal opened. */
export function restoreFocus(opener: HTMLElement | null) {
  if (opener?.isConnected) {
    opener.focus();
    return;
  }
  // The opener can disappear with the action it triggered, such as an archived row.
  document.querySelector<HTMLElement>("main h1")?.focus();
}
