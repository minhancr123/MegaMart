/** Read-only preflight. Run after migrations, against a database copy first. */
import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();
async function main() {
  const stockMismatch = await db.$queryRaw`
    SELECT v."id", v."sku", v."stock", v."reservedQuantity",
      COALESCE(SUM(w."quantity"),0)::bigint AS "warehouseQuantity",
      COALESCE(SUM(w."reservedQuantity"),0)::bigint AS "warehouseReserved"
    FROM "Variant" v LEFT JOIN "WarehouseInventory" w ON w."variantId" = v."id"
    GROUP BY v."id"
    HAVING v."stock" <> COALESCE(SUM(w."quantity"),0)
       OR v."reservedQuantity" <> COALESCE(SUM(w."reservedQuantity"),0)
       OR v."stock" < 0 OR v."reservedQuantity" < 0 OR v."reservedQuantity" > v."stock"`;
  const unallocatedOrders = await db.order.findMany({
    where: {
      status: { in: ["PENDING", "PAID", "PROCESSING", "CONFIRMED"] },
      stockAllocations: { none: {} },
    },
    select: { id: true, code: true, status: true },
  });
  const missingPackage = await db.variant.findMany({
    where: {
      stock: { gt: 0 },
      OR: [
        { weightGrams: null },
        { lengthCm: null },
        { widthCm: null },
        { heightCm: null },
      ],
    },
    select: { id: true, sku: true },
  });
  const missingOrigin = await db.warehouse.findMany({
    where: {
      isActive: true,
      OR: [{ ghnDistrictId: null }, { ghnShopId: null }],
    },
    select: { id: true, code: true },
  });
  const legacyRefunds = await db.refundRequest.findMany({
    where: {
      status: { in: ["PENDING", "APPROVED", "PROCESSING", "EXECUTED"] },
      allocations: { none: {} },
    },
    select: { id: true, orderId: true, amount: true, status: true },
  });
  const receiptsToReview = await db.paymentReceipt.count({
    where: { status: "REVIEW" },
  });
  const failedWebhooks = await db.webhookInbox.count({
    where: { status: "FAILED" },
  });
  console.log(
    JSON.stringify(
      {
        stockMismatch,
        unallocatedOrders,
        missingPackage,
        missingOrigin,
        legacyRefunds,
        receiptsToReview,
        failedWebhooks,
      },
      (_, v) => (typeof v === "bigint" ? v.toString() : v),
      2,
    ),
  );
}
main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
