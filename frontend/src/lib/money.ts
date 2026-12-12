// Money stays in integer cents as BigInt so large-but-valid amounts stay exact.
// None of these helpers throw: invalid input yields null or a placeholder, so a
// bad value in a form or response can never crash a render.

/** Order totals are NUMERIC(14,2) on the server: at most 999999999999.99. */
export const MAX_ORDER_TOTAL_CENTS = 99_999_999_999_999n;
/** Product prices are NUMERIC(12,2) on the server: at most 9999999999.99. */
export const MAX_PRICE_CENTS = 999_999_999_999n;

export const MONEY_PLACEHOLDER = "—";

const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d{0,2}))?$/;

/** Parses a decimal string such as "10.10" into cents, or null when it is not money. */
export function decimalToCents(value: string): bigint | null {
  if (typeof value !== "string") {
    return null;
  }
  const match = DECIMAL_PATTERN.exec(value.trim());
  if (!match) {
    return null;
  }
  const [, sign, whole, fraction = ""] = match;
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return sign ? -cents : cents;
}

export function centsToDecimal(cents: bigint): string {
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const whole = absolute / 100n;
  const fraction = (absolute % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Formats cents as "$1,234.50". Null renders the placeholder. */
export function formatCents(cents: bigint | null): string {
  if (cents === null) {
    return MONEY_PLACEHOLDER;
  }
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const whole = groupThousands((absolute / 100n).toString());
  const fraction = (absolute % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}$${whole}.${fraction}`;
}

/** Formats a server decimal string. An unparseable value renders the placeholder. */
export function formatMoney(value: string): string {
  return formatCents(decimalToCents(value));
}

/** True for a whole number of units that JavaScript can represent exactly. */
export function isWholeQuantity(quantity: number): boolean {
  return Number.isSafeInteger(quantity) && quantity >= 0;
}

/** Unit price times quantity in exact cents, or null for an invalid price or quantity. */
export function lineCents(unitPrice: string, quantity: number): bigint | null {
  const price = decimalToCents(unitPrice);
  if (price === null || !isWholeQuantity(quantity)) {
    return null;
  }
  return price * BigInt(quantity);
}

/** Sums cents. Any null line makes the whole sum unknown. */
export function sumCents(values: ReadonlyArray<bigint | null>): bigint | null {
  let total = 0n;
  for (const value of values) {
    if (value === null) {
      return null;
    }
    total += value;
  }
  return total;
}

/** A plain number for chart axes only. Never use it for arithmetic or display. */
export function decimalToChartValue(value: string): number {
  const cents = decimalToCents(value);
  return cents === null ? 0 : Number(cents) / 100;
}
