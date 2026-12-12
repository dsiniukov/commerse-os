export const POLL_FAST_MS = 1000;
export const POLL_SLOW_MS = 3000;
export const POLL_FAST_WINDOW_MS = 15_000;
export const POLL_STOP_MS = 60_000;

export type PollInput = {
  /** Time since the current observation window started. */
  elapsedMs: number;
  /** Status from the last successful response, or undefined before the first one. */
  status: string | undefined;
  /** True while the document is hidden. */
  hidden: boolean;
  /** True when the order query is in an error state, for example a 404. */
  errored: boolean;
};

/**
 * Automatic refresh for an order detail. Polls only a PENDING order that loaded
 * successfully, 1 s for 15 s, then 3 s, and stops at 60 s. A query in an error state
 * (an unknown id, or a failure after the client's own retries) never polls; the user
 * retries explicitly.
 */
export function pollInterval({ elapsedMs, status, hidden, errored }: PollInput): number | false {
  if (hidden || errored || status !== "PENDING" || elapsedMs >= POLL_STOP_MS) {
    return false;
  }
  return elapsedMs < POLL_FAST_WINDOW_MS ? POLL_FAST_MS : POLL_SLOW_MS;
}

/** The bounded observation window ran out while the order was still pending. */
export function observationExpired(elapsedMs: number, status: string | undefined): boolean {
  return status === "PENDING" && elapsedMs >= POLL_STOP_MS;
}

/**
 * When a hidden tab becomes visible, refetch once and restart the observation window,
 * but only for a pending order that loaded successfully. Never for a 404 or other error.
 */
export function shouldResumeOnVisible(status: string | undefined, errored: boolean): boolean {
  return !errored && status === "PENDING";
}

export function isTerminalStatus(status: string | undefined): boolean {
  return status === "CONFIRMED" || status === "REJECTED" || status === "FAILED";
}

/**
 * Related lists are invalidated once per terminal outcome. Keying on the dispatch
 * attempt makes a redispatch that ends in a new terminal outcome invalidate again.
 */
export function terminalOutcomeKey(status: string | undefined, attempt: number | undefined): string | null {
  if (!isTerminalStatus(status)) {
    return null;
  }
  return `${status}:${attempt ?? 0}`;
}
