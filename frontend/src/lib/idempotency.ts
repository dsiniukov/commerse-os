export type OrderPayload = {
  customer_name: string;
  items: Array<{ product_id: string; quantity: number }>;
};

export type StoredLine = {
  product_id: string;
  name: string;
  sku: string;
  price: string;
  stock_quantity: number;
};

export type SubmissionRecord = {
  idempotencyKey: string;
  submittedPayload: OrderPayload | null;
  ambiguous: boolean;
  lines?: StoredLine[];
};

export const SUBMISSION_STORAGE_KEY = "commerse-os.order-submission";

/** Mirrors the server fingerprint: the name is trimmed and lowercased, lines are sorted. */
export function normalizePayload(payload: OrderPayload): OrderPayload {
  return {
    customer_name: payload.customer_name.trim().toLowerCase(),
    items: payload.items
      .map((item) => ({ product_id: item.product_id, quantity: item.quantity }))
      .sort((left, right) => left.product_id.localeCompare(right.product_id)),
  };
}

export function payloadsEqual(left: OrderPayload, right: OrderPayload): boolean {
  return JSON.stringify(normalizePayload(left)) === JSON.stringify(normalizePayload(right));
}

export function readSubmission(storage: Storage): SubmissionRecord | null {
  const raw = storage.getItem(SUBMISSION_STORAGE_KEY);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as SubmissionRecord;
    if (typeof parsed.idempotencyKey !== "string" || typeof parsed.ambiguous !== "boolean") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeSubmission(storage: Storage, record: SubmissionRecord): void {
  storage.setItem(SUBMISSION_STORAGE_KEY, JSON.stringify(record));
}

export function clearSubmission(storage: Storage): void {
  storage.removeItem(SUBMISSION_STORAGE_KEY);
}

export function createSubmission(): SubmissionRecord {
  return {
    idempotencyKey: crypto.randomUUID(),
    submittedPayload: null,
    ambiguous: false,
  };
}
