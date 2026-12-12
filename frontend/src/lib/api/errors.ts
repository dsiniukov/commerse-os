import { isApiError } from "./client";

type ValidationDetail = { loc?: unknown; msg?: unknown };

/** Field-level reasons from a 422 validation_error, for example "customer name: must not contain control characters". */
function validationSummary(details: unknown): string {
  if (!Array.isArray(details)) {
    return "";
  }
  const parts = details.flatMap((detail: unknown) => {
    if (typeof detail !== "object" || detail === null) {
      return [];
    }
    const { loc, msg } = detail as ValidationDetail;
    if (typeof msg !== "string" || !msg.trim()) {
      return [];
    }
    const field = Array.isArray(loc)
      ? loc
          .filter((part) => part !== "body")
          .map((part) => String(part).replaceAll("_", " "))
          .join(" ")
      : "";
    const reason = msg.replace(/^Value error, /, "");
    return [field ? `${field}: ${reason}` : reason];
  });
  return parts.slice(0, 3).join("; ");
}

export function errorMessage(error: unknown, fallback: string): string {
  if (isApiError(error)) {
    const summary = error.code === "validation_error" ? validationSummary(error.details) : "";
    return summary ? `${error.message} ${summary}.` : error.message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}
