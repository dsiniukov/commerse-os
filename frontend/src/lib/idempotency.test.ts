import {
  clearSubmission,
  createSubmission,
  payloadsEqual,
  readSubmission,
  writeSubmission,
  type OrderPayload,
} from "./idempotency";

const original: OrderPayload = {
  customer_name: "Northwind",
  items: [
    { product_id: "11111111-1111-4111-8111-111111111111", quantity: 2 },
    { product_id: "22222222-2222-4222-8222-222222222222", quantity: 1 },
  ],
};

describe("idempotency records", () => {
  afterEach(() => {
    sessionStorage.clear();
  });

  it("keeps one key and the original payload across a reload", () => {
    const record = { ...createSubmission(), submittedPayload: original, ambiguous: true };
    writeSubmission(sessionStorage, record);
    const loaded = readSubmission(sessionStorage);
    expect(loaded?.idempotencyKey).toBe(record.idempotencyKey);
    expect(loaded?.submittedPayload).toEqual(original);
    expect(loaded?.ambiguous).toBe(true);
  });

  it("treats reordered lines as the same payload and a quantity edit as different", () => {
    const reordered: OrderPayload = {
      customer_name: " Northwind ",
      items: [...original.items].reverse(),
    };
    expect(payloadsEqual(original, reordered)).toBe(true);
    expect(payloadsEqual(original, { ...original, items: [{ ...original.items[0], quantity: 3 }, original.items[1]] })).toBe(false);
  });

  it("compares names exactly as the server fingerprint does", () => {
    // The server trims and lowercases the name, and nothing else.
    expect(payloadsEqual(original, { ...original, customer_name: "  NORTHWIND  " })).toBe(true);
    expect(payloadsEqual(original, { ...original, customer_name: "North wind" })).toBe(false);
    expect(payloadsEqual({ ...original, customer_name: "A B" }, { ...original, customer_name: "A  B" })).toBe(false);
  });

  it("clears only the submission record", () => {
    writeSubmission(sessionStorage, createSubmission());
    clearSubmission(sessionStorage);
    expect(readSubmission(sessionStorage)).toBeNull();
  });
});
