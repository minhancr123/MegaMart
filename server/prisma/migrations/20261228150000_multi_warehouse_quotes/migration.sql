-- Multi-warehouse shipments + manual shipping quote for heavy/oversize bundles
CREATE TABLE "OrderShipment" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "parcel" JSONB,
  "items" JSONB NOT NULL,
  "fee" BIGINT NOT NULL DEFAULT 0,
  "shippingOrderCode" TEXT,
  "carrier" TEXT DEFAULT 'GHN',
  "shippingStatus" TEXT,
  "expectedDeliveryDate" TIMESTAMP(3),
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OrderShipment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrderShipment_orderId_sequence_key" ON "OrderShipment"("orderId", "sequence");
CREATE UNIQUE INDEX "OrderShipment_shippingOrderCode_key" ON "OrderShipment"("shippingOrderCode");
CREATE INDEX "OrderShipment_orderId_idx" ON "OrderShipment"("orderId");
CREATE INDEX "OrderShipment_shippingOrderCode_idx" ON "OrderShipment"("shippingOrderCode");
ALTER TABLE "OrderShipment" ADD CONSTRAINT "OrderShipment_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderShipment" ADD CONSTRAINT "OrderShipment_warehouseId_fkey"
  FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ManualShippingQuote" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "cartId" TEXT NOT NULL,
  "address" JSONB NOT NULL,
  "items" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "quotedFee" BIGINT,
  "note" TEXT,
  "reviewedBy" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "orderId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ManualShippingQuote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ManualShippingQuote_orderId_key" ON "ManualShippingQuote"("orderId");
CREATE INDEX "ManualShippingQuote_userId_cartId_status_idx" ON "ManualShippingQuote"("userId", "cartId", "status");
CREATE INDEX "ManualShippingQuote_status_idx" ON "ManualShippingQuote"("status");
ALTER TABLE "ManualShippingQuote" ADD CONSTRAINT "ManualShippingQuote_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
