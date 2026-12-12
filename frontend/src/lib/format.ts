const ORDER_STATUS_LABELS: Record<string, string> = {
  PENDING: "Pending",
  CONFIRMED: "Confirmed",
  REJECTED: "Rejected",
  FAILED: "Failed",
};

const STOCK_STATUS_LABELS: Record<string, string> = {
  in_stock: "In stock",
  low_stock: "Low stock",
  out_of_stock: "Out of stock",
};

const DISPATCH_LABELS: Record<string, string> = {
  confirmed: "Broker accepted",
  failed: "Dispatch failed",
  uncertain: "Dispatch uncertain",
  not_dispatched: "Not dispatched",
};

const EVENT_LABELS: Record<string, string> = {
  order_created: "Order created",
  order_confirmed: "Order confirmed",
  order_rejected: "Order rejected",
  order_failed: "Processing failed",
  order_redispatched: "Redispatched",
  dispatch_confirmed: "Broker accepted",
  dispatch_failed: "Dispatch failed",
  dispatch_uncertain: "Dispatch uncertain",
};

export function orderStatusLabel(status: string): string {
  return ORDER_STATUS_LABELS[status] ?? status;
}

export function stockStatusLabel(status: string): string {
  return STOCK_STATUS_LABELS[status] ?? status;
}

export function dispatchLabel(status: string): string {
  return DISPATCH_LABELS[status] ?? status;
}

export function eventLabel(eventType: string): string {
  return EVENT_LABELS[eventType] ?? eventType;
}

export function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function eventDetail(details: Record<string, unknown>): string {
  const preferred = ["reason", "detail", "message", "failure_reason"];
  for (const key of preferred) {
    const value = details[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  const parts = Object.entries(details)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([key, value]) => `${key.replaceAll("_", " ")}: ${String(value)}`);
  return parts.join(" · ");
}

export function canRedispatch(status: string): boolean {
  return status === "PENDING" || status === "FAILED";
}
