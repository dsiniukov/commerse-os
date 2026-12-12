import { z } from "zod";

// These mirror the API limits. The server stays authoritative and re-validates.
export const MAX_ORDER_LINE_QUANTITY = 1_000_000;
export const MAX_ORDER_LINES = 100;
export const MAX_STOCK_QUANTITY = 1_000_000_000;

const grouped = new Intl.NumberFormat("en-US");

export function formatCount(value: number): string {
  return grouped.format(value);
}

/** "1 product", "2 products". */
export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${formatCount(count)} ${count === 1 ? singular : plural}`;
}

/** C0 control characters (U+0000 to U+001F) and DEL (U+007F), which the API rejects. */
export function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** A trimmed, non-empty, single-line text field, matching the API's text rules. */
export function textField(label: string, max: number) {
  return z
    .string()
    .trim()
    .min(1, `${label} is required.`)
    // Counted in characters (code points), as the API counts them, not UTF-16 units.
    .refine((value) => [...value].length <= max, {
      message: `${label} must be at most ${formatCount(max)} characters.`,
    })
    .refine((value) => !hasControlCharacters(value), {
      message: `${label} cannot contain tabs, line breaks, or other control characters.`,
    });
}

/** Mirrors the API's SKU rule: 2-64 letters, digits, and hyphens, not starting with a hyphen. */
const SKU_PATTERN = /^[A-Z0-9][A-Z0-9-]{1,63}$/;

export function skuField() {
  return z
    .string()
    .trim()
    .min(1, "SKU is required.")
    .refine((value) => SKU_PATTERN.test(value.toUpperCase()), {
      message: "SKU must be 2-64 characters using letters, digits, and hyphens.",
    });
}

/**
 * A whole-number field fed by an <input type="number"> registered with valueAsNumber.
 * An empty input arrives as NaN and is reported as missing, not as a type error.
 */
export function wholeNumberField({
  missing,
  label,
  min,
  max,
}: {
  missing: string;
  label: string;
  min: number;
  max: number;
}) {
  return z
    .number({ error: missing })
    .min(min, min === 0 ? `${label} cannot be negative.` : `${label} must be at least ${formatCount(min)}.`)
    .max(max, `${label} cannot exceed ${formatCount(max)}.`)
    .int(`${label} must be a whole number.`);
}
