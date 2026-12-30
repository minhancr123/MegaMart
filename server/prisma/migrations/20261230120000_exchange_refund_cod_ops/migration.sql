-- AlterTable
ALTER TABLE "Settings" ADD COLUMN     "eInvoiceProvider" TEXT DEFAULT 'LOCAL',
ADD COLUMN     "refundChannels" JSONB;

-- CreateTable
CREATE TABLE "RefundItem" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "allocationId" TEXT,
    "quantity" INTEGER NOT NULL,
    "amount" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExchangeRequest" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "originalOrderId" TEXT NOT NULL,
    "replacementOrderId" TEXT,
    "userId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "idempotencyKey" TEXT,
    "returnItems" JSONB NOT NULL,
    "replacementItems" JSONB NOT NULL,
    "receivedItems" JSONB,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExchangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExchangeEvent" (
    "id" TEXT NOT NULL,
    "exchangeId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT,
    "note" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExchangeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodRemittance" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "allocatedAmount" BIGINT NOT NULL DEFAULT 0,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodRemittance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodRemittanceAllocation" (
    "id" TEXT NOT NULL,
    "remittanceId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "paymentSettlementId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodRemittanceAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EInvoice" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "taxAuthorityCode" TEXT,
    "lookupUrl" TEXT,
    "signedHash" TEXT,
    "signature" TEXT,
    "payload" JSONB,
    "issuedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RefundItem_requestId_idx" ON "RefundItem"("requestId");

-- CreateIndex
CREATE INDEX "RefundItem_orderItemId_idx" ON "RefundItem"("orderItemId");

-- CreateIndex
CREATE INDEX "RefundItem_allocationId_idx" ON "RefundItem"("allocationId");

-- CreateIndex
CREATE UNIQUE INDEX "ExchangeRequest_code_key" ON "ExchangeRequest"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ExchangeRequest_replacementOrderId_key" ON "ExchangeRequest"("replacementOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "ExchangeRequest_idempotencyKey_key" ON "ExchangeRequest"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ExchangeRequest_originalOrderId_status_idx" ON "ExchangeRequest"("originalOrderId", "status");

-- CreateIndex
CREATE INDEX "ExchangeRequest_replacementOrderId_idx" ON "ExchangeRequest"("replacementOrderId");

-- CreateIndex
CREATE INDEX "ExchangeEvent_exchangeId_createdAt_idx" ON "ExchangeEvent"("exchangeId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CodRemittance_reference_key" ON "CodRemittance"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "CodRemittanceAllocation_paymentSettlementId_key" ON "CodRemittanceAllocation"("paymentSettlementId");

-- CreateIndex
CREATE INDEX "CodRemittanceAllocation_shipmentId_idx" ON "CodRemittanceAllocation"("shipmentId");

-- CreateIndex
CREATE UNIQUE INDEX "CodRemittanceAllocation_remittanceId_shipmentId_key" ON "CodRemittanceAllocation"("remittanceId", "shipmentId");

-- CreateIndex
CREATE UNIQUE INDEX "EInvoice_orderId_key" ON "EInvoice"("orderId");

-- CreateIndex
CREATE INDEX "EInvoice_status_idx" ON "EInvoice"("status");

-- AddForeignKey
ALTER TABLE "RefundItem" ADD CONSTRAINT "RefundItem_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundItem" ADD CONSTRAINT "RefundItem_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundItem" ADD CONSTRAINT "RefundItem_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "OrderStockAllocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExchangeRequest" ADD CONSTRAINT "ExchangeRequest_originalOrderId_fkey" FOREIGN KEY ("originalOrderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExchangeRequest" ADD CONSTRAINT "ExchangeRequest_replacementOrderId_fkey" FOREIGN KEY ("replacementOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExchangeEvent" ADD CONSTRAINT "ExchangeEvent_exchangeId_fkey" FOREIGN KEY ("exchangeId") REFERENCES "ExchangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodRemittanceAllocation" ADD CONSTRAINT "CodRemittanceAllocation_remittanceId_fkey" FOREIGN KEY ("remittanceId") REFERENCES "CodRemittance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodRemittanceAllocation" ADD CONSTRAINT "CodRemittanceAllocation_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "OrderShipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EInvoice" ADD CONSTRAINT "EInvoice_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

