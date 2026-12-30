import { getEffectivePrice } from "./price.util";

export interface ActiveFlashSale {
  itemId: string;
  salePrice: number;
  endTime: Date;
}

/**
 * Pick the best active Flash Sale item for each variant.
 * Quota comes from FlashSaleItem.soldCount < quantity.
 */
export async function getActiveFlashSalePrices(
  client: any,
  variantIds: string[],
  now: Date = new Date(),
): Promise<Map<string, ActiveFlashSale>> {
  const result = new Map<string, ActiveFlashSale>();
  const ids = [...new Set(variantIds.filter(Boolean))];
  if (ids.length === 0) return result;
  const items = await client.flashSaleItem.findMany({
    where: {
      variantId: { in: ids },
      flashSale: {
        active: true,
        startTime: { lte: now },
        endTime: { gte: now },
      },
      soldCount: { lt: client.flashSaleItem.fields.quantity },
    },
    include: { flashSale: { select: { endTime: true } } },
  });
  for (const item of items) {
    const salePrice = Number(item.salePrice);
    if (!(salePrice > 0)) continue;
    const current = result.get(item.variantId);
    if (
      !current ||
      salePrice < current.salePrice ||
      (salePrice === current.salePrice &&
        item.flashSale.endTime < current.endTime)
    ) {
      result.set(item.variantId, {
        itemId: item.id,
        salePrice,
        endTime: item.flashSale.endTime,
      });
    }
  }
  return result;
}

/**
 * Effective unit price: Flash Sale only replaces the regular price when it is
 * actually cheaper. Returns the flash item id only when that flash price wins.
 */
export function getFlashAwareUnitPrice(
  variant: any,
  flash: ActiveFlashSale | undefined,
  now: Date = new Date(),
): { price: number; flashSaleItemId: string | null } {
  const regular = getEffectivePrice(variant, now);
  if (flash && flash.salePrice > 0 && flash.salePrice < regular) {
    return { price: flash.salePrice, flashSaleItemId: flash.itemId };
  }
  return { price: regular, flashSaleItemId: null };
}

export function getFlashAwarePrice(
  variant: any,
  flash: ActiveFlashSale | undefined,
  now: Date = new Date(),
): number {
  return getFlashAwareUnitPrice(variant, flash, now).price;
}

/** Atomically reserve Flash Sale quota during checkout. */
export async function claimFlashSaleQuota(
  tx: any,
  flashSaleItemId: string,
  quantity: number,
): Promise<boolean> {
  const changed = await tx.$executeRaw`
    UPDATE "FlashSaleItem"
    SET "soldCount" = "soldCount" + ${quantity}, "updatedAt" = NOW()
    WHERE "id" = ${flashSaleItemId}
      AND "soldCount" + ${quantity} <= "quantity"
  `;
  return Number(changed) === 1;
}

/** Return quota when an order is canceled/failed before fulfillment. */
export async function releaseFlashSaleQuota(
  tx: any,
  items: Array<{ flashSaleItemId?: string | null; quantity: number }>,
) {
  for (const item of items) {
    if (!item.flashSaleItemId || !item.quantity) continue;
    await tx.$executeRaw`
      UPDATE "FlashSaleItem"
      SET "soldCount" = GREATEST(0, "soldCount" - ${item.quantity}), "updatedAt" = NOW()
      WHERE "id" = ${item.flashSaleItemId}
    `;
  }
}
