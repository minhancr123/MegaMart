CREATE TABLE "PaymentSettlement" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "paymentId" TEXT NOT NULL REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "amount" BIGINT NOT NULL CHECK ("amount" > 0),
  "reference" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "PaymentSettlement_paymentId_reference_key" ON "PaymentSettlement"("paymentId", "reference");
