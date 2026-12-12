import {
  observationExpired,
  POLL_FAST_MS,
  POLL_SLOW_MS,
  pollInterval,
  shouldResumeOnVisible,
  terminalOutcomeKey,
} from "./polling";

const visiblePending = { status: "PENDING", hidden: false, errored: false };

describe("order polling", () => {
  it("polls a pending order quickly, then slowly, then stops at 60 seconds", () => {
    expect(pollInterval({ ...visiblePending, elapsedMs: 0 })).toBe(POLL_FAST_MS);
    expect(pollInterval({ ...visiblePending, elapsedMs: 14_999 })).toBe(POLL_FAST_MS);
    expect(pollInterval({ ...visiblePending, elapsedMs: 15_000 })).toBe(POLL_SLOW_MS);
    expect(pollInterval({ ...visiblePending, elapsedMs: 59_999 })).toBe(POLL_SLOW_MS);
    expect(pollInterval({ ...visiblePending, elapsedMs: 60_000 })).toBe(false);
  });

  it("stops for a terminal status or a hidden document", () => {
    expect(pollInterval({ ...visiblePending, elapsedMs: 1000, status: "CONFIRMED" })).toBe(false);
    expect(pollInterval({ ...visiblePending, elapsedMs: 1000, status: "REJECTED" })).toBe(false);
    expect(pollInterval({ ...visiblePending, elapsedMs: 1000, status: "FAILED" })).toBe(false);
    expect(pollInterval({ ...visiblePending, elapsedMs: 1000, hidden: true })).toBe(false);
  });

  it("never polls a query in an error state, such as an unknown order id", () => {
    expect(pollInterval({ elapsedMs: 0, status: undefined, hidden: false, errored: true })).toBe(false);
    // A failed refresh keeps the last pending data but must not keep hammering the API.
    expect(pollInterval({ ...visiblePending, elapsedMs: 1000, errored: true })).toBe(false);
  });

  it("does not schedule polling before the first successful response", () => {
    expect(pollInterval({ elapsedMs: 0, status: undefined, hidden: false, errored: false })).toBe(false);
  });

  it("reports an expired observation only for a pending order", () => {
    expect(observationExpired(59_999, "PENDING")).toBe(false);
    expect(observationExpired(60_000, "PENDING")).toBe(true);
    expect(observationExpired(120_000, "CONFIRMED")).toBe(false);
    expect(observationExpired(120_000, undefined)).toBe(false);
  });

  it("resumes on visibility only for a pending order that loaded", () => {
    expect(shouldResumeOnVisible("PENDING", false)).toBe(true);
    expect(shouldResumeOnVisible("PENDING", true)).toBe(false);
    expect(shouldResumeOnVisible(undefined, true)).toBe(false);
    expect(shouldResumeOnVisible("CONFIRMED", false)).toBe(false);
  });

  it("keys related-query invalidation on the terminal outcome and dispatch attempt", () => {
    expect(terminalOutcomeKey("PENDING", 1)).toBeNull();
    expect(terminalOutcomeKey(undefined, undefined)).toBeNull();
    expect(terminalOutcomeKey("FAILED", 1)).toBe("FAILED:1");
    expect(terminalOutcomeKey("CONFIRMED", 2)).toBe("CONFIRMED:2");
    expect(terminalOutcomeKey("CONFIRMED", 2)).not.toBe(terminalOutcomeKey("FAILED", 1));
  });
});
