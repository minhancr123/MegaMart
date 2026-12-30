-- AlterTable
ALTER TABLE "public"."Variant" ADD COLUMN     "heightCm" INTEGER,
ADD COLUMN     "lengthCm" INTEGER,
ADD COLUMN     "weightGrams" INTEGER,
ADD COLUMN     "widthCm" INTEGER;

-- AlterTable
ALTER TABLE "public"."Order" ADD COLUMN     "checkoutKey" TEXT;

-- AlterTable
ALTER TABLE "public"."Payment" ADD COLUMN     "refundedAmount" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "settledAmount" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "settledAt" TIMESTAMP(3),
ADD COLUMN     "settlementReference" TEXT;

-- AlterTable
ALTER TABLE "public"."Warehouse" ADD COLUMN     "ghnDistrictId" INTEGER;

-- AlterTable
ALTER TABLE "public"."RefundRequest" ADD COLUMN     "executedAt" TIMESTAMP(3),
ADD COLUMN     "processingAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "public"."OrderStockAllocation" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RESERVED',
    "returnedQuantity" INTEGER NOT NULL DEFAULT 0,
    "lots" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderStockAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."StockReturnReceipt" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "allocationId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "disposition" TEXT NOT NULL,
    "serials" JSONB,
    "note" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockReturnReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."RefundAllocation" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,

    CONSTRAINT "RefundAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."PaymentReceipt" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "orderId" TEXT,
    "amount" BIGINT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "raw" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."WebhookInbox" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookInbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderStockAllocation_orderId_status_idx" ON "public"."OrderStockAllocation"("orderId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "OrderStockAllocation_orderId_variantId_warehouseId_key" ON "public"."OrderStockAllocation"("orderId", "variantId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "StockReturnReceipt_idempotencyKey_key" ON "public"."StockReturnReceipt"("idempotencyKey");

-- CreateIndex
CREATE INDEX "RefundAllocation_paymentId_idx" ON "public"."RefundAllocation"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundAllocation_requestId_paymentId_key" ON "public"."RefundAllocation"("requestId", "paymentId");

-- CreateIndex
CREATE INDEX "PaymentReceipt_status_createdAt_idx" ON "public"."PaymentReceipt"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentReceipt_provider_externalId_key" ON "public"."PaymentReceipt"("provider", "externalId");

-- CreateIndex
CREATE INDEX "WebhookInbox_status_availableAt_idx" ON "public"."WebhookInbox"("status", "availableAt");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookInbox_provider_eventKey_key" ON "public"."WebhookInbox"("provider", "eventKey");

-- CreateIndex
CREATE UNIQUE INDEX "Order_checkoutKey_key" ON "public"."Order"("checkoutKey");

-- AddForeignKey
ALTER TABLE "public"."OrderStockAllocation" ADD CONSTRAINT "OrderStockAllocation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."OrderStockAllocation" ADD CONSTRAINT "OrderStockAllocation_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "public"."Variant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."OrderStockAllocation" ADD CONSTRAINT "OrderStockAllocation_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "public"."Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."StockReturnReceipt" ADD CONSTRAINT "StockReturnReceipt_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "public"."OrderStockAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."RefundAllocation" ADD CONSTRAINT "RefundAllocation_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "public"."RefundRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."RefundAllocation" ADD CONSTRAINT "RefundAllocation_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "public"."Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PaymentReceipt" ADD CONSTRAINT "PaymentReceipt_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Preserve known legacy refunds. COD remittance is deliberately not inferred from delivery.
UPDATE "Payment" SET "refundedAmount" = "amount" WHERE "status" = 'REFUNDED';
UPDATE "Payment" SET "settledAmount" = "amount", "settledAt" = "updatedAt"
WHERE "status" IN ('PAID','REFUNDED') AND "provider" NOT IN ('COD','OTHER');

-- NOT VALID preserves legacy rows for explicit reconciliation while enforcing new writes.
ALTER TABLE "Variant" ADD CONSTRAINT "Variant_stock_nonnegative" CHECK ("stock" >= 0 AND "reservedQuantity" >= 0 AND "reservedQuantity" <= "stock") NOT VALID;
ALTER TABLE "WarehouseInventory" ADD CONSTRAINT "WarehouseInventory_stock_nonnegative" CHECK ("quantity" >= 0 AND "reservedQuantity" >= 0 AND "reservedQuantity" <= "quantity") NOT VALID;
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_balance_nonnegative" CHECK ("balance" >= 0) NOT VALID;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_amount_bounds" CHECK ("amount" >= 0 AND "refundedAmount" >= 0 AND "refundedAmount" <= "amount" AND "settledAmount" >= 0 AND "settledAmount" <= "amount") NOT VALID;
ALTER TABLE "OrderStockAllocation" ADD CONSTRAINT "OrderStockAllocation_quantity_bounds" CHECK ("quantity" > 0 AND "returnedQuantity" >= 0 AND "returnedQuantity" <= "quantity");
ALTER TABLE "RefundAllocation" ADD CONSTRAINT "RefundAllocation_positive" CHECK ("amount" > 0);
