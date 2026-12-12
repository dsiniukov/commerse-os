import { describe, expect, it } from "vitest";

import { MAX_STOCK_QUANTITY, skuField, textField, wholeNumberField } from "./validation";

describe("skuField", () => {
  const sku = skuField();

  it("accepts what the API accepts", () => {
    expect(sku.safeParse("ab").success).toBe(true);
    expect(sku.safeParse(" lmp-harbor-005 ").success).toBe(true);
    expect(sku.safeParse("A".repeat(64)).success).toBe(true);
  });

  it("rejects what the API rejects", () => {
    expect(sku.safeParse("").success).toBe(false);
    expect(sku.safeParse("A").success).toBe(false);
    expect(sku.safeParse("-AB").success).toBe(false);
    expect(sku.safeParse("A B").success).toBe(false);
    expect(sku.safeParse("AB_C").success).toBe(false);
    expect(sku.safeParse("A".repeat(65)).success).toBe(false);
  });
});

describe("textField", () => {
  const name = textField("Name", 5);

  it("trims and requires a value", () => {
    expect(name.parse("  abc ")).toBe("abc");
    expect(name.safeParse("   ").success).toBe(false);
  });

  it("rejects control characters and overlong values", () => {
    expect(name.safeParse("a\u0000b").success).toBe(false);
    expect(name.safeParse("a\tb").success).toBe(false);
    expect(name.safeParse("abcdef").success).toBe(false);
  });

  it("counts characters, not UTF-16 units, as the API does", () => {
    // Five emoji are five characters but ten UTF-16 units.
    expect(name.safeParse("😀😀😀😀😀").success).toBe(true);
    expect(name.safeParse("😀😀😀😀😀😀").success).toBe(false);
  });
});

describe("wholeNumberField", () => {
  const stock = wholeNumberField({ missing: "Enter stock.", label: "Stock", min: 0, max: MAX_STOCK_QUANTITY });

  it("reports an empty number input as missing", () => {
    const result = stock.safeParse(Number.NaN);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Enter stock.");
  });

  it("enforces bounds and whole numbers", () => {
    expect(stock.safeParse(0).success).toBe(true);
    expect(stock.safeParse(-1).success).toBe(false);
    expect(stock.safeParse(1.5).success).toBe(false);
    expect(stock.safeParse(MAX_STOCK_QUANTITY + 1).success).toBe(false);
  });
});
