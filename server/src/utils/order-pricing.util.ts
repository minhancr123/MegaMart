export interface PricingLineInput {
  variantId: string;
  quantity: number;
  unitPrice: number;
  taxRatePercent: number;
}

export interface PricedLine extends PricingLineInput {
  lineSubtotal: number;
  discountAllocated: number;
  taxAmount: number;
}

export function resolveVatPercent(envRaw: string | undefined): number {
  if (envRaw === undefined || envRaw === "") return 10;
  const raw = Number(envRaw);
  if (Number.isNaN(raw)) return 10;
  const percent = raw > 1 ? raw : raw * 100;
  return Math.min(100, Math.max(0, percent));
}

/**
 * Allocate an integer discount across lines proportionally using largest
 * remainder so sum(allocations) === discount exactly.
 */
export function allocateDiscount(
  lines: Array<{ lineSubtotal: number }>,
  discount: number,
): number[] {
  const total = lines.reduce((s, l) => s + l.lineSubtotal, 0);
  const safeDiscount = Math.max(0, Math.min(Math.round(discount), total));
  if (safeDiscount === 0 || total === 0) return lines.map(() => 0);
  const exact = lines.map((l) => (l.lineSubtotal / total) * safeDiscount);
  const allocated = exact.map((n) => Math.floor(n));
  let residual = safeDiscount - allocated.reduce((s, n) => s + n, 0);
  const order = exact
    .map((n, i) => ({ i, frac: n - Math.floor(n) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const row of order) {
    if (residual <= 0) break;
    if (lines[row.i].lineSubtotal > allocated[row.i]) {
      allocated[row.i]++;
      residual--;
    }
  }
  return allocated;
}

/**
 * Per-item VAT after allocating item-level discount, rounded per line.
 * Shipping is not taxed here (matches the existing VAT_RATE=0.1 model).
 */
export function priceOrderLines(
  lines: PricingLineInput[],
  itemDiscount: number,
): {
  lines: PricedLine[];
  subtotal: number;
  itemDiscount: number;
  taxTotal: number;
} {
  const base = lines.map((l) => ({
    ...l,
    lineSubtotal: Math.round(l.unitPrice) * l.quantity,
  }));
  const allocations = allocateDiscount(base, itemDiscount);
  const priced = base.map((l, i) => {
    const taxable = Math.max(0, l.lineSubtotal - allocations[i]);
    const rate = Math.min(100, Math.max(0, Number(l.taxRatePercent) || 0));
    return {
      ...l,
      discountAllocated: allocations[i],
      taxAmount: Math.round((taxable * rate) / 100),
    };
  });
  return {
    lines: priced,
    subtotal: priced.reduce((s, l) => s + l.lineSubtotal, 0),
    itemDiscount: priced.reduce((s, l) => s + l.discountAllocated, 0),
    taxTotal: priced.reduce((s, l) => s + l.taxAmount, 0),
  };
}
