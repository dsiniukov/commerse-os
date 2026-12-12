import {
  centsToDecimal,
  decimalToCents,
  formatCents,
  formatMoney,
  lineCents,
  MAX_ORDER_TOTAL_CENTS,
  sumCents,
} from "./money";

describe("money", () => {
  it("keeps decimal strings exact in cents", () => {
    expect(decimalToCents("10.10")).toBe(1010n);
    expect(decimalToCents("0.01")).toBe(1n);
    expect(decimalToCents("-2.5")).toBe(-250n);
    expect(centsToDecimal(1010n)).toBe("10.10");
    expect(formatMoney("34.00")).toBe("$34.00");
  });

  it("multiplies a line without floating-point drift", () => {
    expect(sumCents([lineCents("10.10", 3), lineCents("0.10", 1)])).toBe(3040n);
    expect(centsToDecimal(3040n)).toBe("30.40");
  });

  it("groups thousands when formatting", () => {
    expect(formatMoney("1234567.80")).toBe("$1,234,567.80");
    expect(formatMoney("-1000.00")).toBe("-$1,000.00");
    expect(formatMoney("999.99")).toBe("$999.99");
  });

  it("stays exact beyond Number.MAX_SAFE_INTEGER cents", () => {
    const cents = lineCents("9999999999.99", 1_000_000);
    expect(cents).toBe(999_999_999_999n * 1_000_000n);
    expect(formatCents(cents)).toBe("$9,999,999,999,990,000.00");
    expect(cents !== null && cents > MAX_ORDER_TOTAL_CENTS).toBe(true);
    expect(formatCents(MAX_ORDER_TOTAL_CENTS)).toBe("$999,999,999,999.99");
  });

  it("returns null or a placeholder instead of throwing", () => {
    expect(decimalToCents("1e22")).toBeNull();
    expect(decimalToCents("abc")).toBeNull();
    expect(decimalToCents("1.234")).toBeNull();
    expect(formatMoney("not money")).toBe("—");
    expect(lineCents("10.00", Number.NaN)).toBeNull();
    expect(lineCents("10.00", 1e22)).toBeNull();
    expect(lineCents("10.00", 1.5)).toBeNull();
    expect(lineCents("10.00", Number.POSITIVE_INFINITY)).toBeNull();
    expect(sumCents([100n, null])).toBeNull();
    expect(formatCents(null)).toBe("—");
    // A malformed API response must not crash the page that formats it.
    expect(decimalToCents(null as unknown as string)).toBeNull();
    expect(formatMoney(12.5 as unknown as string)).toBe("—");
  });
});
