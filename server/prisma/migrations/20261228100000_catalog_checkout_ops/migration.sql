-- Flash Sale + per-item tax + serial warranty + supplier ledger + loyalty point lots
ALTER TYPE "StockMovementType" ADD VALUE IF NOT EXISTS 'PURCHASE_RETURN';

ALTER TABLE "Product" ADD COLUMN "taxRate" DOUBLE PRECISION;

ALTER TABLE "Variant"
  ADD COLUMN "serialRequired" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "warrantyMonths" INTEGER;

ALTER TABLE "Order"
  ADD COLUMN "invoiceNumber" TEXT,
  ADD COLUMN "invoiceIssuedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "Order_invoiceNumber_key" ON "Order"("invoiceNumber");

ALTER TABLE "OrderItem"
  ADD COLUMN "flashSaleItemId" TEXT,
  ADD COLUMN "taxRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN "taxAmount" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "discountAllocated" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE "SerialNumber"
  ADD COLUMN "soldAt" TIMESTAMP(3),
  ADD COLUMN "warrantyUntil" TIMESTAMP(3);

ALTER TABLE "PurchaseOrder"
  ADD COLUMN "overReceiptTolerancePercent" DOUBLE PRECISION NOT NULL DEFAULT 0;

ALTER TABLE "LoyaltyTransaction" ADD COLUMN "expiresAt" TIMESTAMP(3);

CREATE TABLE "LoyaltyPointLot" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "orderId" TEXT,
  "idempotencyKey" TEXT,
  "points" INTEGER NOT NULL,
  "remainingPoints" INTEGER NOT NULL,
  "earnedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LoyaltyPointLot_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LoyaltyPointLot_idempotencyKey_key" ON "LoyaltyPointLot"("idempotencyKey");
CREATE INDEX "LoyaltyPointLot_userId_expiresAt_idx" ON "LoyaltyPointLot"("userId", "expiresAt");
CREATE INDEX "LoyaltyPointLot_orderId_idx" ON "LoyaltyPointLot"("orderId");
ALTER TABLE "LoyaltyPointLot" ADD CONSTRAINT "LoyaltyPointLot_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SupplierPayable" (
  "id" TEXT NOT NULL,
  "supplierId" TEXT NOT NULL,
  "purchaseOrderId" TEXT,
  "stockMovementId" TEXT,
  "type" TEXT NOT NULL,
  "amount" BIGINT NOT NULL,
  "reference" TEXT,
  "note" TEXT,
  "idempotencyKey" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupplierPayable_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SupplierPayable_idempotencyKey_key" ON "SupplierPayable"("idempotencyKey");
CREATE INDEX "SupplierPayable_supplierId_createdAt_idx" ON "SupplierPayable"("supplierId", "createdAt");
CREATE INDEX "SupplierPayable_purchaseOrderId_idx" ON "SupplierPayable"("purchaseOrderId");
CREATE INDEX "SupplierPayable_stockMovementId_idx" ON "SupplierPayable"("stockMovementId");
