from decimal import ROUND_HALF_UP, Decimal

MONEY = Decimal("0.01")


def quantize_money(value: Decimal) -> Decimal:
    return value.quantize(MONEY, rounding=ROUND_HALF_UP)


def money_str(value: Decimal) -> str:
    return format(quantize_money(value), "f")
