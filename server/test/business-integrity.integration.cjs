// Run only against a disposable database named megamart_integrity_test.
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
require("reflect-metadata");
const url = process.env.TEST_DATABASE_URL;
if (!url || new URL(url).pathname !== "/megamart_integrity_test")
  throw new Error(
    "TEST_DATABASE_URL must target the disposable megamart_integrity_test database",
  );
process.env.DATABASE_URL = url;
process.env.SEPAY_ACCOUNT_NUMBER = "test-account";
process.env.VAT_RATE = "0.1";
process.env.JWT_SECRET = "local-integrity-test-signing-secret";
const { PrismaClient } = require("@prisma/client");
const { ConfigService } = require("@nestjs/config");
const { WalletService } = require("../dist/src/modules/wallet/wallet.service");
const {
  OrderStockService,
} = require("../dist/src/modules/orders/order-stock.service");
const { OrdersService } = require("../dist/src/modules/orders/orders.service");
const {
  PaymentService,
} = require("../dist/src/modules/payment/payment.service");
const {
  PaymentController,
} = require("../dist/src/modules/payment/payment.controller");
const { CartService } = require("../dist/src/modules/cart/cart.service");
const { CartController } = require("../dist/src/modules/cart/cart.controller");
const {
  InventoryService,
} = require("../dist/src/modules/inventory/inventory.service");
const {
  VoucherService,
} = require("../dist/src/modules/vouchers/voucher.service");
const {
  ShippingService,
} = require("../dist/src/modules/shipping/shipping.service");
const {
  AnalyticsService,
} = require("../dist/src/modules/analytics/analytics.service");
const {
  WebhookInboxService,
} = require("../dist/src/modules/webhook-inbox/webhook-inbox.service");
const {
  RefundRouterService,
} = require("../dist/src/modules/refund/refund-router.service");
const {
  WalletRefundProvider,
} = require("../dist/src/modules/refund/providers/wallet-refund.provider");
const {
  ManualRefundProvider,
} = require("../dist/src/modules/refund/providers/manual-refund.provider");
const {
  LoyaltyService,
} = require("../dist/src/modules/loyalty/loyalty.service");
const {
  ShippersService,
} = require("../dist/src/modules/shippers/shippers.service");
const {
  CloudinaryService,
} = require("../dist/src/modules/images/cloudinary.service");
const db = new PrismaClient({ datasources: { db: { url } } });
const audit = { log: async () => {} };
const email = {
  sendInvoice: async () => {},
  sendShipmentUpdate: async () => {},
};
const config = new ConfigService({
  SEPAY_ACCOUNT_NUMBER: "test-account",
  VNPAY_TMN_CODE: "test-merchant",
  VNPAY_HASH_SECRET: "test-vnpay-secret",
});
const wallet = new WalletService(db);
const stock = new OrderStockService();
const inbox = new WebhookInboxService(db);
const shipping = new ShippingService(config, db);
shipping.calculateFee = async () => ({ fee: 30000 });
const refunds = new RefundRouterService(
  db,
  new WalletRefundProvider(wallet),
  {
    refund: async () => ({
      ok: false,
      status: "APPROVED",
      channel: "MANUAL",
      needsManualFallback: true,
    }),
  },
  new ManualRefundProvider(),
);
const loyalty = new LoyaltyService(db);
const shippers = new ShippersService(db);
const orders = new OrdersService(
  db,
  audit,
  shipping,
  stock,
  inbox,
  wallet,
  refunds,
  shippers,
  loyalty,
  new VoucherService(db),
  email,
);
const payment = new PaymentService(db, config, undefined, email, inbox);
const inventory = new InventoryService(db, audit, email);
const cartService = new CartService(db);
let user, other, variant, warehouse, cart;
function dto(overrides = {}) {
  return {
    cartId: cart.id,
    idempotencyKey: crypto.randomUUID(),
    paymentMethod: "COD",
    shipping: {
      fullName: "Test",
      phone: "0900000000",
      address: "Test",
      districtId: 1,
      wardCode: "1",
    },
    totals: { subtotal: 100000, tax: 10000, shippingFee: 30000, total: 140000 },
    ...overrides,
  };
}
async function place(overrides = {}) {
  return orders.createOrder(dto(overrides), user.id);
}
async function shipped() {
  const o = await place();
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" });
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" });
  return o;
}
async function delivered() {
  const o = await shipped();
  await orders.updateOrderStatus(o.id, { status: "DELIVERED" });
  return o;
}
async function completeRefund(o, amount, key = crypto.randomUUID()) {
  const r = await orders.requestRefund(
    o.id,
    { amount, reason: "Test partial", method: "WALLET", idempotencyKey: key },
    user.id,
  );
  await orders.reviewRefund(r.id, { action: "approve" }, "admin");
  return orders.reviewRefund(r.id, { action: "complete" }, "admin");
}
before(async () => {
  await db.$connect();
});
after(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await db.$executeRawUnsafe(
    'TRUNCATE TABLE "User", "Warehouse", "Product", "Voucher", "WebhookInbox", "PaymentReceipt", "RefundAllocation", "StockReturnReceipt", "OrderStockAllocation", "OrderShipment", "ManualShippingQuote", "FlashSale", "Supplier", "PurchaseOrder", "SupplierPayable", "LoyaltyPointLot", "Settings", "RefundItem", "ExchangeRequest", "ExchangeEvent", "CodRemittance", "CodRemittanceAllocation", "EInvoice" CASCADE',
  );
  user = await db.user.create({
    data: {
      email: "buyer@integrity.test",
      passwordHash: "test",
      name: "Buyer",
    },
  });
  other = await db.user.create({
    data: { email: "other@integrity.test", passwordHash: "test" },
  });
  const product = await db.product.create({
    data: { name: "Test product", slug: crypto.randomUUID() },
  });
  variant = await db.variant.create({
    data: {
      productId: product.id,
      sku: crypto.randomUUID(),
      price: 100000n,
      stock: 10,
      weightGrams: 500,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
    },
  });
  warehouse = await db.warehouse.create({
    data: {
      name: "Test warehouse",
      code: crypto.randomUUID(),
      ghnDistrictId: 1,
      ghnShopId: 1,
    },
  });
  await db.warehouseInventory.create({
    data: { warehouseId: warehouse.id, variantId: variant.id, quantity: 10 },
  });
  cart = await db.cart.create({
    data: {
      userId: user.id,
      items: { create: { variantId: variant.id, quantity: 1 } },
    },
  });
});

test("F01: forged discount without voucher cannot create a free paid order", async () => {
  const o = await place({
    totals: {
      subtotal: 0,
      tax: 0,
      total: 0,
      shippingFee: 30000,
      discount: 999999999,
    },
  });
  assert.equal(o.total, 140000);
  assert.equal(o.discountAmount, 0);
  assert.equal(o.status, "PENDING");
});
test("F01: actual voucher discount is used and global usage quota survives concurrent checkout", async () => {
  await db.voucher.create({
    data: {
      code: "ONCE",
      title: "One use",
      type: "FIXED",
      value: 10000,
      usageLimit: 1,
    },
  });
  const c2 = await db.cart.create({
    data: {
      userId: other.id,
      items: { create: { variantId: variant.id, quantity: 1 } },
    },
  });
  const results = await Promise.allSettled([
    place({
      voucherCode: "ONCE",
      totals: { subtotal: 100000, tax: 10000, total: 0, discount: 999999 },
    }),
    orders.createOrder(dto({ cartId: c2.id, voucherCode: "ONCE" }), other.id),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const o = results.find((r) => r.status === "fulfilled").value;
  assert.equal(o.total, 129000);
  assert.equal(
    (await db.voucher.findUnique({ where: { code: "ONCE" } })).usedCount,
    1,
  );
});
test("F02/F10: missing/bad credentials rejected; raw-body HMAC ACK only after persisted inbox", async () => {
  const ctrl = new PaymentController(payment, inbox);
  process.env.SEPAY_WEBHOOK_SECRET = "local-secret";
  process.env.SEPAY_API_KEY = "local-key";
  const data = {
    id: 1,
    transferType: "in",
    transferAmount: 140000,
    accountNumber: "test-account",
    content: "ORD123456",
  };
  const rawBody = Buffer.from(JSON.stringify(data, null, 2));
  await assert.rejects(
    ctrl.handleWebhook(data, { headers: {}, rawBody }, {}),
    /hết hạn|chữ ký/,
  );
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature =
    "sha256=" +
    crypto
      .createHmac("sha256", "local-secret")
      .update(timestamp + ".")
      .update(rawBody)
      .digest("hex");
  let code;
  const res = {
    status(c) {
      code = c;
      return this;
    },
    json(d) {
      return d;
    },
  };
  const req = {
    rawBody,
    headers: { "x-sepay-signature": signature, "x-sepay-timestamp": timestamp },
  };
  assert.deepEqual(await ctrl.handleWebhook(data, req, res), { success: true });
  assert.equal(code, 200);
  assert.equal(await db.webhookInbox.count(), 1);
  await ctrl.handleWebhook(data, req, res);
  assert.equal(await db.webhookInbox.count(), 1);
  req.rawBody = Buffer.from(JSON.stringify(data));
  await assert.rejects(ctrl.handleWebhook(data, req, res), /không hợp lệ/);
  delete process.env.SEPAY_WEBHOOK_SECRET;
  delete process.env.SEPAY_API_KEY;
  await assert.rejects(
    ctrl.handleWebhook(data, { headers: {}, rawBody }, res),
    /chưa cấu hình/,
  );
});
test("F03: foreign cart mutations, checkout and payment access rejected", async () => {
  const item = await db.cartItem.findFirst({ where: { cartId: cart.id } });
  await assert.rejects(
    cartService.updateCartItem(item.id, { quantity: 2 }, other.id),
    /quyền/,
  );
  await assert.rejects(
    cartService.removeItemFromCart(item.id, other.id),
    /quyền/,
  );
  const ctrl = new CartController(cartService);
  await assert.rejects(
    ctrl.getCartByUserId(user.id, { user: { userId: other.id } }),
    /quyền/,
  );
  await assert.rejects(
    orders.createOrder(dto(), other.id),
    /Giỏ hàng không thuộc/,
  );
  const o = await place();
  await assert.rejects(
    payment.assertOrderAccess(o.id, { userId: other.id, role: "USER" }),
    /quyền/,
  );
});
test("F04: reserve and ship update both inventory books, lot, serial and movement exactly once", async () => {
  const lot = await db.lot.create({
    data: {
      code: crypto.randomUUID(),
      warehouseId: warehouse.id,
      variantId: variant.id,
      quantity: 10,
      initialQty: 10,
    },
  });
  await db.serialNumber.create({
    data: { serial: "SERIAL-1", variantId: variant.id, lotId: lot.id },
  });
  const o = await place();
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } }))
      .reservedQuantity,
    1,
  );
  assert.equal((await db.warehouseInventory.findFirst()).reservedQuantity, 1);
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" });
  const results = await Promise.allSettled([
    orders.updateOrderStatus(o.id, { status: "SHIPPING" }),
    orders.updateOrderStatus(o.id, { status: "SHIPPING" }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    9,
  );
  const w = await db.warehouseInventory.findFirst();
  assert.equal(w.quantity, 9);
  assert.equal(w.reservedQuantity, 0);
  assert.equal(
    (await db.lot.findUnique({ where: { id: lot.id } })).quantity,
    9,
  );
  assert.equal(
    (await db.serialNumber.findUnique({ where: { serial: "SERIAL-1" } }))
      .orderId,
    o.id,
  );
  assert.equal(await db.stockMovement.count({ where: { orderId: o.id } }), 1);
});
async function legacyOrder() {
  return db.order.create({
    data: {
      code: `ORD${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`,
      userId: user.id,
      total: 100000n,
      items: { create: { variantId: variant.id, price: 100000n, quantity: 1 } },
      payments: { create: { provider: "COD", amount: 100000n } },
    },
  });
}

test("F04: legacy allocation preserves original aggregate hold and ships both books", async () => {
  const o = await legacyOrder();
  await db.variant.update({
    where: { id: variant.id },
    data: { reservedQuantity: 1 },
  });
  await orders.allocateLegacyOrder(o.id, warehouse.id);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } }))
      .reservedQuantity,
    1,
  );
  assert.equal((await db.warehouseInventory.findFirst()).reservedQuantity, 1);
  await assert.rejects(orders.allocateLegacyOrder(o.id, warehouse.id));
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" });
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" });
  const v = await db.variant.findUnique({ where: { id: variant.id } });
  const w = await db.warehouseInventory.findFirst();
  assert.equal(v.stock, 9);
  assert.equal(w.quantity, 9);
  assert.equal(v.reservedQuantity, 0);
  assert.equal(w.reservedQuantity, 0);
});

test("F04: corrupt legacy order cannot allocate or release another order's hold", async () => {
  const active = await place();
  const legacy = await legacyOrder();
  await assert.rejects(orders.allocateLegacyOrder(legacy.id, warehouse.id));
  await assert.rejects(orders.cancelOrder(legacy.id, user.id));
  assert.equal(
    (await db.order.findUnique({ where: { id: legacy.id } })).status,
    "PENDING",
  );
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } }))
      .reservedQuantity,
    1,
  );
  assert.equal((await db.warehouseInventory.findFirst()).reservedQuantity, 1);
  assert.equal(
    await db.orderStockAllocation.count({
      where: { orderId: active.id, status: "RESERVED" },
    }),
    1,
  );
  await orders.cancelOrder(active.id, user.id);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } }))
      .reservedQuantity,
    0,
  );
  assert.equal((await db.warehouseInventory.findFirst()).reservedQuantity, 0);
});

test("F05: loss and financial refund do not restore sellable stock", async () => {
  const o = await shipped();
  await orders.updateOrderStatus(o.id, { status: "FAILED" });
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    9,
  );
  assert.equal((await db.warehouseInventory.findFirst()).quantity, 9);
});
test("F05: receiving QC sellable returns restores only received quantity, and retries are idempotent", async () => {
  const o = await delivered();
  const a = await db.orderStockAllocation.findFirst({
    where: { orderId: o.id },
  });
  const receipt = {
    allocationId: a.id,
    quantity: 1,
    disposition: "SELLABLE",
    note: "QC passed",
    idempotencyKey: crypto.randomUUID(),
  };
  await orders.receiveReturn(o.id, receipt, "admin");
  await orders.receiveReturn(o.id, receipt, "admin");
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    10,
  );
  assert.equal((await db.warehouseInventory.findFirst()).quantity, 10);
  assert.equal(await db.stockReturnReceipt.count(), 1);
});
test("F06: partial refunds preserve balance, repeat completion does not pay twice; second refund can finish", async () => {
  const o = await delivered();
  const r = await completeRefund(o, 10000);
  const p = await db.payment.findFirst({ where: { orderId: o.id } });
  assert.equal(p.refundedAmount, 10000n);
  assert.equal(p.status, "PAID");
  assert.equal(
    (await db.order.findUnique({ where: { id: o.id } })).status,
    "DELIVERED",
  );
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    9,
  );
  await orders.reviewRefund(r.id, { action: "complete" }, "admin");
  assert.equal(
    (await db.wallet.findUnique({ where: { userId: user.id } })).balance,
    10000n,
  );
  await completeRefund(o, 130000);
  assert.equal(
    (await db.wallet.findUnique({ where: { userId: user.id } })).balance,
    140000n,
  );
  assert.equal(
    (await db.order.findUnique({ where: { id: o.id } })).status,
    "REFUNDED",
  );
});
test("F06: paid canceled order refunds successfully while remaining canceled", async () => {
  const o = await place({ paymentMethod: "BANK_TRANSFER" });
  await payment.processBankTransferWebhook({
    id: 1,
    content: o.code,
    transferType: "in",
    transferAmount: 140000,
    accountNumber: "test-account",
  });
  await orders.cancelOrder(o.id, user.id);
  await completeRefund(o, 140000);
  assert.equal(
    (await db.order.findUnique({ where: { id: o.id } })).status,
    "CANCELED",
  );
  assert.equal(
    (await db.payment.findFirst({ where: { orderId: o.id } })).refundedAmount,
    140000n,
  );
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    10,
  );
});
test("F07: concurrent wallet credits, debit and duplicate refund keep exact balance and ledger", async () => {
  await Promise.all([
    wallet.credit(user.id, 100, "credit-a"),
    wallet.credit(user.id, 200, "credit-b"),
  ]);
  assert.equal(
    (await db.wallet.findUnique({ where: { userId: user.id } })).balance,
    300n,
  );
  await Promise.all([
    wallet.credit(user.id, 50, "credit-c"),
    wallet.credit(user.id, 50, "credit-c"),
    wallet.debit(user.id, 75),
  ]);
  assert.equal(
    (await db.wallet.findUnique({ where: { userId: user.id } })).balance,
    275n,
  );
  assert.equal(await db.walletTransaction.count(), 4);
});
test("F08: same checkout key creates one order; concurrent last-item checkouts sell at most once", async () => {
  const d = dto();
  const result = await Promise.all([
    orders.createOrder(d, user.id),
    orders.createOrder(d, user.id),
  ]);
  assert.equal(result[0].id, result[1].id);
  assert.equal(await db.order.count(), 1);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } }))
      .reservedQuantity,
    1,
  );
  await orders.cancelOrder(result[0].id, user.id);
  await db.variant.update({ where: { id: variant.id }, data: { stock: 1 } });
  await db.warehouseInventory.updateMany({ data: { quantity: 1 } });
  await db.cartItem.create({
    data: { cartId: cart.id, variantId: variant.id, quantity: 1 },
  });
  const c2 = await db.cart.create({
    data: {
      userId: other.id,
      items: { create: { variantId: variant.id, quantity: 1 } },
    },
  });
  const checked = await Promise.allSettled([
    place(),
    orders.createOrder(dto({ cartId: c2.id }), other.id),
  ]);
  assert.equal(checked.filter((r) => r.status === "fulfilled").length, 1);
});
test("F08: concurrent movement completion, cancellation and refund quota cannot duplicate effects", async () => {
  const m = await inventory.createStockMovement(
    {
      type: "EXPORT",
      warehouseId: warehouse.id,
      items: [{ variantId: variant.id, quantity: 2 }],
    },
    user.id,
  );
  const done = await Promise.allSettled([
    inventory.completeStockMovement(m.id),
    inventory.completeStockMovement(m.id),
  ]);
  assert.equal(done.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await db.warehouseInventory.findFirst()).quantity, 8);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    8,
  );
  const o = await delivered();
  const requests = await Promise.allSettled([
    orders.requestRefund(o.id, { reason: "a", amount: 100000 }, user.id),
    orders.requestRefund(o.id, { reason: "b", amount: 100000 }, user.id),
  ]);
  assert.equal(requests.filter((r) => r.status === "fulfilled").length, 1);
});
test("F09: wrong direction/account, partial code and wrong amount never mark bank payment paid", async () => {
  const o = await place({ paymentMethod: "BANK_TRANSFER" });
  for (const [id, extra] of [
    [1, { transferType: "out" }],
    [2, { accountNumber: "wrong" }],
    [3, { content: o.code.slice(0, -1) }],
    [4, { transferAmount: 139999 }],
  ]) {
    await payment.processBankTransferWebhook({
      id,
      content: o.code,
      transferType: "in",
      transferAmount: 140000,
      accountNumber: "test-account",
      ...extra,
    });
  }
  assert.equal(
    (await db.payment.findFirst({ where: { orderId: o.id } })).status,
    "PENDING",
  );
  await Promise.all([
    payment.processBankTransferWebhook({
      id: 5,
      content: o.code,
      transferType: "in",
      transferAmount: 140000,
      accountNumber: "test-account",
    }),
    payment.processBankTransferWebhook({
      id: 5,
      content: o.code,
      transferType: "in",
      transferAmount: 140000,
      accountNumber: "test-account",
    }),
  ]);
  assert.equal(
    (await db.payment.findFirst({ where: { orderId: o.id } })).status,
    "PAID",
  );
  assert.equal(
    await db.paymentReceipt.count({ where: { externalId: "5" } }),
    1,
  );
});
function signedVnp(o, response = "00", transaction = "vnp-1") {
  const p = {
    vnp_TxnRef: o.code,
    vnp_ResponseCode: response,
    vnp_TmnCode: "test-merchant",
    vnp_TransactionNo: transaction,
    vnp_Amount: "14000000",
  };
  p.vnp_SecureHash = crypto
    .createHmac("sha512", "test-vnpay-secret")
    .update(
      require("qs").stringify(
        Object.fromEntries(
          Object.keys(p)
            .sort()
            .map((k) => [k, p[k]]),
        ),
        { encode: false },
      ),
    )
    .digest("hex");
  return p;
}
test("F09: late VNPay failure never downgrades paid transaction; receipt works after operational confirmation", async () => {
  const o = await place({ paymentMethod: "VNPAY" });
  await payment.handleVNPayCallback(signedVnp(o));
  await payment.handleVNPayCallback(signedVnp(o, "24", "vnp-failed"));
  assert.equal(
    (await db.payment.findFirst({ where: { orderId: o.id } })).status,
    "PAID",
  );
  await payment.handleVNPayCallback(signedVnp(o));
  assert.equal(await db.paymentReceipt.count(), 1);
});
test("F09: late incoming money after cancellation is recorded for reconciliation without resurrecting order", async () => {
  const o = await place({ paymentMethod: "BANK_TRANSFER" });
  await orders.cancelOrder(o.id, user.id);
  await payment.processBankTransferWebhook({
    id: 1,
    content: o.code,
    transferType: "in",
    transferAmount: 140000,
    accountNumber: "test-account",
  });
  assert.equal(
    (await db.order.findUnique({ where: { id: o.id } })).status,
    "CANCELED",
  );
  assert.equal(
    (await db.payment.findFirst({ where: { orderId: o.id } })).status,
    "PAID",
  );
  assert.equal((await db.paymentReceipt.findFirst()).status, "REVIEW");
});
test("F10: committed inbox survives handler failure, replay and expired processing lease", async () => {
  const r = await inbox.enqueue("TEST", "event-1", { value: 1 });
  let n = 0;
  inbox.register("TEST", async () => {
    if (++n === 1) throw new Error("transient test failure");
  });
  await inbox.drain();
  assert.equal(
    (await db.webhookInbox.findUnique({ where: { id: r.id } })).status,
    "PENDING",
  );
  await db.webhookInbox.update({
    where: { id: r.id },
    data: { status: "PROCESSING", lockedAt: new Date(Date.now() - 360000) },
  });
  await inbox.drain();
  assert.equal(
    (await db.webhookInbox.findUnique({ where: { id: r.id } })).status,
    "COMPLETED",
  );
  assert.equal(n, 2);
});
test("F11: GHN failures never use client fee, oversize/missing package dimensions blocked", async () => {
  const fn = shipping.calculateFee;
  shipping.calculateFee = async () => {
    throw new Error("timeout");
  };
  try {
    await assert.rejects(
      place({ totals: { shippingFee: 0 } }),
      /cước vận chuyển/,
    );
  } finally {
    shipping.calculateFee = fn;
  }
  assert.equal(await db.order.count(), 0);
  assert.throws(
    () =>
      shipping.buildParcel([{ quantity: 1, variant: { weightGrams: 500 } }]),
    /kiện hàng/,
  );
  assert.throws(
    () =>
      shipping.buildParcel([
        {
          quantity: 1,
          variant: {
            weightGrams: 25000,
            lengthCm: 100,
            widthCm: 100,
            heightCm: 100,
          },
        },
      ]),
    /nặng/,
  );
});
test("F12: mixed wallet/COD counts only received money, COD settlement and canceled liability remain explicit", async () => {
  await wallet.credit(user.id, 10000, "fund");
  const o = await place({ useWalletAmount: 10000 });
  const analytics = new AnalyticsService(db);
  let stats = await analytics.getRevenueStats("day");
  assert.equal(stats.paidRevenue, 10000);
  assert.equal(stats.totalRevenue, 0);
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" });
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" });
  await orders.updateOrderStatus(o.id, { status: "DELIVERED" });
  // Bypass the presentation cache for assertions by creating a distinct cache key/date.
  stats = await analytics.getRevenueStats("day", new Date());
  assert.equal(stats.codReceivable, 130000);
  assert.equal(stats.paidRevenue, 10000);
  const cod = await db.payment.findFirst({
    where: { orderId: o.id, provider: "COD" },
  });
  await payment.settleCod(cod.id, 130000, "COD-BATCH-1");
  stats = await analytics.getRevenueStats("day", new Date());
  assert.equal(stats.paidRevenue, 140000);
  assert.equal(stats.codReceivable, 0);
});

test("F06: crash after payout leaves EXECUTED and resumes accounting without a second payment", async () => {
  const o = await delivered();
  const r = await orders.requestRefund(
    o.id,
    { amount: 10000, reason: "crash test", method: "WALLET" },
    user.id,
  );
  await orders.reviewRefund(r.id, { action: "approve" }, "admin");
  await db.$executeRawUnsafe(
    `CREATE FUNCTION integrity_fail_refund() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."refundedAmount" > OLD."refundedAmount" THEN RAISE EXCEPTION 'accounting temporarily unavailable'; END IF; RETURN NEW; END $$`,
  );
  await db.$executeRawUnsafe(
    `CREATE TRIGGER integrity_refund_fault BEFORE UPDATE ON "Payment" FOR EACH ROW EXECUTE FUNCTION integrity_fail_refund()`,
  );
  try {
    await assert.rejects(
      orders.reviewRefund(r.id, { action: "complete" }, "admin"),
      /temporarily/,
    );
  } finally {
    await db.$executeRawUnsafe(
      'DROP TRIGGER integrity_refund_fault ON "Payment"',
    );
    await db.$executeRawUnsafe("DROP FUNCTION integrity_fail_refund()");
  }
  assert.equal(
    (await db.refundRequest.findUnique({ where: { id: r.id } })).status,
    "EXECUTED",
  );
  assert.equal(
    (await db.wallet.findUnique({ where: { userId: user.id } })).balance,
    10000n,
  );
  await orders.reviewRefund(r.id, { action: "complete" }, "admin");
  assert.equal(
    (await db.refundRequest.findUnique({ where: { id: r.id } })).status,
    "COMPLETED",
  );
  assert.equal(
    (await db.wallet.findUnique({ where: { userId: user.id } })).balance,
    10000n,
  );
  assert.equal(
    await db.walletTransaction.count({ where: { refundRequestId: r.id } }),
    1,
  );
});
test("F05: damaged return records receipt without restoring inventory", async () => {
  const o = await delivered();
  const a = await db.orderStockAllocation.findFirst({
    where: { orderId: o.id },
  });
  await orders.receiveReturn(
    o.id,
    {
      allocationId: a.id,
      quantity: 1,
      disposition: "DAMAGED",
      note: "QC damaged",
      idempotencyKey: crypto.randomUUID(),
    },
    "admin",
  );
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    9,
  );
  assert.equal((await db.warehouseInventory.findFirst()).quantity, 9);
  assert.equal(
    (await db.stockReturnReceipt.findFirst()).disposition,
    "DAMAGED",
  );
});
test("P1: VNPay callback verifies special-character values and rejects array params", async () => {
  const o = await place({ paymentMethod: "VNPAY" });
  const p = {
    vnp_TxnRef: o.code,
    vnp_ResponseCode: "00",
    vnp_TmnCode: "test-merchant",
    vnp_TransactionNo: "vnp-special",
    vnp_Amount: "14000000",
    vnp_OrderInfo: "Thanh toan 100% + phí",
    vnp_BankCode: "NCB",
  };
  const hash = crypto
    .createHmac("sha512", "test-vnpay-secret")
    .update(
      require("qs").stringify(
        Object.fromEntries(
          Object.keys(p)
            .sort()
            .map((k) => [k, p[k]]),
        ),
        { encode: false },
      ),
    )
    .digest("hex");
  const result = await payment.handleVNPayCallback({
    ...p,
    vnp_SecureHash: hash,
  });
  assert.equal(result.success, true);
  assert.equal(
    (await db.payment.findFirst({ where: { orderId: o.id } })).status,
    "PAID",
  );
  await assert.rejects(
    payment.handleVNPayCallback({
      ...p,
      vnp_TxnRef: [o.code],
      vnp_SecureHash: hash,
    }),
    /Tham số VNPay/,
  );
});

test("F09: changing an unpaid method preserves the already paid wallet amount", async () => {
  await wallet.credit(user.id, 10000, "fund");
  const o = await place({ useWalletAmount: 10000 });
  await orders.updatePaymentMethod(o.id, "BANK_TRANSFER", user.id);
  const payments = await db.payment.findMany({ where: { orderId: o.id } });
  assert.equal(payments.find((p) => p.provider === "WALLET").status, "PAID");
  assert.equal(
    payments.find((p) => p.provider === "BANK_TRANSFER").amount,
    130000n,
  );
});
test("F12: COD settles by multiple idempotent vouchers and cannot exceed amount collected", async () => {
  const o = await delivered();
  const p = await db.payment.findFirst({ where: { orderId: o.id } });
  await payment.settleCod(p.id, 40000, "batch-a", "admin");
  await payment.settleCod(p.id, 40000, "batch-a", "admin");
  await payment.settleCod(p.id, 100000, "batch-b", "admin");
  assert.equal(
    (await db.payment.findUnique({ where: { id: p.id } })).settledAmount,
    140000n,
  );
  assert.equal(
    await db.paymentSettlement.count({ where: { paymentId: p.id } }),
    2,
  );
  await assert.rejects(payment.settleCod(p.id, 1, "batch-c", "admin"), /vượt/);
});
test("F12: paid canceled orders stay visible as an outstanding refund liability", async () => {
  const o = await place({ paymentMethod: "BANK_TRANSFER" });
  await payment.processBankTransferWebhook({
    id: 99,
    content: o.code,
    transferType: "in",
    transferAmount: 140000,
    accountNumber: "test-account",
  });
  await orders.cancelOrder(o.id, user.id);
  const stats = await new AnalyticsService(db).getRevenueStats(
    "day",
    new Date(Date.now() + 1),
  );
  assert.equal(stats.refundLiability, 140000);
  assert.equal(stats.paidRevenue, 140000);
});
test("P1: webhook inbox purges old completed rows but keeps failed/recent rows", async () => {
  const oldDone = await inbox.enqueue("TEST", "old-done", { n: 1 });
  const newDone = await inbox.enqueue("TEST", "new-done", { n: 2 });
  const oldFailed = await inbox.enqueue("TEST", "old-failed", { n: 3 });
  const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
  await db.webhookInbox.updateMany({
    where: { id: { in: [oldDone.id, oldFailed.id] } },
    data: { status: "COMPLETED", createdAt: old },
  });
  await db.webhookInbox.update({
    where: { id: newDone.id },
    data: { status: "COMPLETED" },
  });
  await db.webhookInbox.update({
    where: { id: oldFailed.id },
    data: { status: "FAILED", createdAt: old },
  });
  await inbox.purgeCompleted();
  assert.equal(
    await db.webhookInbox.count({ where: { id: oldDone.id } }),
    0,
  );
  assert.equal(
    await db.webhookInbox.count({ where: { id: newDone.id } }),
    1,
  );
  assert.equal(
    await db.webhookInbox.count({ where: { id: oldFailed.id } }),
    1,
  );
});

test("P2: Flash Sale price applies to cart and checkout, quota is atomic and released on cancel", async () => {
  const fs = await db.flashSale.create({
    data: {
      name: "E2E Flash",
      active: true,
      startTime: new Date(Date.now() - 3600000),
      endTime: new Date(Date.now() + 3600000),
      items: {
        create: {
          variantId: variant.id,
          salePrice: 80000n,
          quantity: 1,
        },
      },
    },
    include: { items: true },
  });
  const flashItem = fs.items[0];
  const cartView = await cartService.getCartByUserId(user.id);
  assert.equal(cartView.items[0].variant.salePrice, 80000);
  assert.equal(cartView.items[0].flashSale?.itemId, flashItem.id);
  const o = await place();
  assert.equal(o.items[0].price, 80000);
  assert.equal(o.vatAmount, 8000);
  assert.equal(o.total, 118000);
  assert.equal(
    (await db.flashSaleItem.findUnique({ where: { id: flashItem.id } }))
      .soldCount,
    1,
  );
  await orders.cancelOrder(o.id, user.id);
  assert.equal(
    (await db.flashSaleItem.findUnique({ where: { id: flashItem.id } }))
      .soldCount,
    0,
  );
  assert.equal(
    (await db.orderItem.findUnique({ where: { id: o.items[0].id } }))
      .flashSaleItemId,
    flashItem.id,
  );
});

test("P2: Flash Sale quota race sells at most quota; loser gets conflict", async () => {
  const fs = await db.flashSale.create({
    data: {
      name: "Race Flash",
      active: true,
      startTime: new Date(Date.now() - 3600000),
      endTime: new Date(Date.now() + 3600000),
      items: { create: { variantId: variant.id, salePrice: 70000n, quantity: 1 } },
    },
    include: { items: true },
  });
  const c2 = await db.cart.create({
    data: {
      userId: other.id,
      items: { create: { variantId: variant.id, quantity: 1 } },
    },
  });
  const res = await Promise.allSettled([
    orders.createOrder(dto(), user.id),
    orders.createOrder(dto({ cartId: c2.id }), other.id),
  ]);
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(res.filter((r) => r.status === "rejected").length, 1);
  assert.equal(
    (await db.flashSaleItem.findUnique({ where: { id: fs.items[0].id } }))
      .soldCount,
    1,
  );
});

test("P2: per-product VAT, discount allocation and invoice document", async () => {
  await db.product.update({ where: { id: variant.productId }, data: { taxRate: 8 } });
  await db.voucher.create({
    data: {
      code: "TAX10K",
      title: "Tax test",
      type: "FIXED",
      value: 10000,
      usageLimit: 2,
    },
  });
  const o = await place({
    voucherCode: "TAX10K",
    totals: { subtotal: 100000, tax: 10000, total: 130000, discount: 10000, shippingFee: 30000 },
  });
  assert.equal(o.vatAmount, 7200); // (100000 - 10000) * 8%
  assert.equal(o.total, 127200);
  const item = await db.orderItem.findFirst({ where: { orderId: o.id } });
  assert.equal(item.taxRate, 8);
  assert.equal(item.taxAmount, 7200n);
  assert.equal(item.discountAllocated, 10000n);
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" });
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" });
  await orders.updateOrderStatus(o.id, { status: "DELIVERED" });
  const invoice = await orders.getOrderInvoice(o.id);
  assert.match(invoice.invoiceNumber, /^INV-/);
  assert.equal(invoice.summary.subtotal, 100000);
  assert.equal(invoice.summary.discountTotal, 10000);
  assert.equal(invoice.summary.taxTotal, 7200);
  assert.equal(invoice.summary.total, 127200);
  assert.equal(invoice.lines[0].taxRate, 8);
  assert.equal(invoice.lines[0].taxAmount, 7200);
  const { allocateDiscount } = require("../dist/src/utils/order-pricing.util");
  const alloc = allocateDiscount(
    [{ lineSubtotal: 33333 }, { lineSubtotal: 66667 }],
    10000,
  );
  assert.equal(alloc.reduce((s, n) => s + n, 0), 10000);
  assert.ok(Math.abs(alloc[0] - 3333) <= 1 && Math.abs(alloc[1] - 6667) <= 1);
});

test("P2: partial refund revokes loyalty proportionally and point lots expire", async () => {
  const o = await delivered();
  let u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 14);
  await completeRefund(o, 70000);
  u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 7);
  await completeRefund(o, 70000);
  u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 0);

  await loyalty.adminAdjustPoints(user.id, 50, "expiry test");
  u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 50);
  await db.loyaltyPointLot.updateMany({
    where: { userId: user.id },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  const expired = await loyalty.expirePoints(new Date());
  assert.equal(expired.expiredPoints, 50);
  u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 0);
  assert.equal(
    await db.loyaltyTransaction.count({
      where: { userId: user.id, type: "EXPIRE" },
    }),
    1,
  );
});

test("P2: PO over-receipt tolerance, supplier return and supplier payable ledger", async () => {
  const supplier = await db.supplier.create({
    data: { name: "E2E Supplier", code: crypto.randomUUID() },
  });
  const po = await inventory.createPurchaseOrder(
    {
      supplierId: supplier.id,
      warehouseId: warehouse.id,
      notes: "E2E PO",
      overReceiptTolerancePercent: 10,
      items: [{ variantId: variant.id, orderedQty: 10, unitPrice: 50000 }],
    },
    user.id,
  );
  await inventory.sendPurchaseOrder(po.id);
  const over = await inventory.createStockMovement(
    {
      type: "IMPORT",
      warehouseId: warehouse.id,
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      items: [{ variantId: variant.id, quantity: 12, unitPrice: 50000 }],
    },
    user.id,
  );
  await assert.rejects(inventory.completeStockMovement(over.id), /vượt PO/);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    10,
  );
  const ok = await inventory.createStockMovement(
    {
      type: "IMPORT",
      warehouseId: warehouse.id,
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      items: [{ variantId: variant.id, quantity: 11, unitPrice: 50000 }],
    },
    user.id,
  );
  await inventory.completeStockMovement(ok.id);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    21,
  );
  const poAfter = await db.purchaseOrder.findUnique({
    where: { id: po.id },
    include: { items: true },
  });
  assert.equal(poAfter.items[0].receivedQty, 11);
  assert.equal(poAfter.status, "COMPLETED");
  let payables = await inventory.getSupplierPayables(supplier.id);
  assert.equal(payables.balance, 550000);
  await inventory.recordSupplierPayment(
    supplier.id,
    { amount: 200000, reference: "PAY-E2E-1" },
    user.id,
  );
  await assert.rejects(
    inventory.recordSupplierPayment(
      supplier.id,
      { amount: 1000, reference: "PAY-E2E-1" },
      user.id,
    ),
    /đã được ghi nhận/,
  );
  const ret = await inventory.createStockMovement(
    {
      type: "PURCHASE_RETURN",
      warehouseId: warehouse.id,
      supplierId: supplier.id,
      items: [{ variantId: variant.id, quantity: 2, unitPrice: 50000 }],
    },
    user.id,
  );
  await inventory.completeStockMovement(ret.id);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    19,
  );
  payables = await inventory.getSupplierPayables(supplier.id);
  assert.equal(payables.balance, 250000);
  await assert.rejects(
    inventory.recordSupplierPayment(
      supplier.id,
      { amount: 300000, reference: "PAY-E2E-2" },
      user.id,
    ),
    /vượt công nợ/,
  );
});

test("P2: multi-warehouse checkout splits allocations/shipments and ships both warehouses", async () => {
  const w2 = await db.warehouse.create({
    data: {
      name: "Kho 2",
      code: crypto.randomUUID(),
      ghnDistrictId: 1455,
      ghnShopId: 888,
    },
  });
  const mainInv = await db.warehouseInventory.findFirst({
    where: { warehouseId: warehouse.id, variantId: variant.id },
  });
  await db.warehouseInventory.update({
    where: { id: mainInv.id },
    data: { quantity: 7 },
  });
  await db.warehouseInventory.create({
    data: { warehouseId: w2.id, variantId: variant.id, quantity: 8 },
  });
  await db.variant.update({ where: { id: variant.id }, data: { stock: 15 } });
  await db.cartItem.updateMany({ data: { quantity: 10 } });
  const base = dto();
  const o = await orders.createOrder(
    {
      ...base,
      totals: { ...base.totals, shippingFee: 60000, total: 1160000 },
    },
    user.id,
  );
  assert.equal(o.total, 1160000);
  assert.equal(o.shippingFee, 60000);
  const shipments = await db.orderShipment.findMany({
    where: { orderId: o.id },
    include: { warehouse: true },
  });
  assert.equal(shipments.length, 2);
  assert.deepEqual(
    shipments.map((s) => [s.warehouseId, s.fee]).sort(),
    [
      [warehouse.id, 30000n],
      [w2.id, 30000n],
    ].sort(),
  );
  const allocs = await db.orderStockAllocation.findMany({
    where: { orderId: o.id },
  });
  assert.equal(allocs.length, 2);
  assert.deepEqual(
    allocs.map((a) => a.quantity).sort((a, b) => a - b),
    [3, 7],
  );
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" });
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" });
  const inv1 = await db.warehouseInventory.findFirst({
    where: { warehouseId: warehouse.id, variantId: variant.id },
  });
  const inv2 = await db.warehouseInventory.findFirst({
    where: { warehouseId: w2.id, variantId: variant.id },
  });
  assert.equal(inv1.quantity, 0);
  assert.equal(inv2.quantity, 5);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    5,
  );
});

test("E2E recorded flow: COD checkout → GHN label/handover → delivered → COD reconcile → buyer confirms → completed + invoice", async () => {
  const originalCreate = shipping.createGhnOrder;
  const originalPrint = shipping.printGhnOrder;
  const originalCancel = shipping.cancelGhnOrder;
  const createdCalls = [];
  shipping.createGhnOrder = async (input) => {
    createdCalls.push(input);
    return {
      orderCode: "GHN-FLOW-0001",
      fee: 30000,
      expectedDelivery: null,
      metadata: { mock: true },
    };
  };
  shipping.printGhnOrder = async (code) => ({
    token: `print-${code}`,
    printUrl: `http://print.invalid/${code}`,
  });
  shipping.cancelGhnOrder = async () => true;
  try {
    const shipperA = await shippers.createShipper({
      email: "shipper-a@integrity.test",
      password: "Shipper123!",
      name: "Shipper A",
      phone: "0901111111",
      vehiclePlate: "29A-11111",
    });
    const shipperB = await shippers.createShipper({
      email: "shipper-b@integrity.test",
      password: "Shipper123!",
      name: "Shipper B",
      phone: "0902222222",
      vehiclePlate: "29A-22222",
    });
    const shipperOff = await shippers.createShipper({
      email: "shipper-off@integrity.test",
      password: "Shipper123!",
      name: "Shipper Off",
      phone: "0903333333",
      vehiclePlate: "29A-33333",
      isActive: false,
    });
    const o = await place();
    assert.equal(o.status, "PENDING");

    // Admin xử lý → tự động phân công shipper active ít đơn nhất
    await orders.updateOrderStatus(o.id, { status: "PROCESSING" }, "admin");
    let dbOrder = await db.order.findUnique({ where: { id: o.id } });
    assert.ok([shipperA.id, shipperB.id].includes(dbOrder.assignedShipperId));
    // Admin chỉ định shipper cụ thể; shipper tạm nghỉ bị từ chối
    await assert.rejects(
      orders.assignShipper(o.id, shipperOff.id, "admin"),
      /ngừng hoạt động/,
    );
    const assigned = await orders.assignShipper(o.id, shipperB.id, "admin");
    assert.equal(assigned.assignedShipperId, shipperB.id);
    assert.equal(assigned.assignedShipper?.phone, "0902222222");
    assert.equal(assigned.assignedShipper?.vehiclePlate, "29A-22222");

    // Xác nhận (tự tạo vận đơn GHN) → in vận đơn → bàn giao
    await orders.updateOrderStatus(o.id, { status: "CONFIRMED" }, "admin");
    assert.equal(createdCalls.length, 1);
    let shipment = await db.orderShipment.findFirst({
      where: { orderId: o.id },
    });
    assert.equal(shipment.shippingOrderCode, "GHN-FLOW-0001");
    assert.equal(shipment.shippingStatus, "ready_to_pick");

    const printed = await orders.printGhnShipment(o.id, "admin");
    assert.equal(printed.token, "print-GHN-FLOW-0001");
    // Bàn giao phải giữ đúng shipper được phân công
    const handed = await orders.handoverToShipper(o.id, undefined, "admin");
    assert.equal(handed.status, "SHIPPING");
    dbOrder = await db.order.findUnique({ where: { id: o.id } });
    assert.equal(dbOrder.assignedShipperId, shipperB.id);
    shipment = await db.orderShipment.findUnique({
      where: { id: shipment.id },
    });
    assert.equal(shipment.shippingStatus, "delivering");

    // Chưa giao thành công thì chưa được đối soát COD kiện.
    let pay = await db.payment.findFirst({ where: { orderId: o.id } });
    await assert.rejects(
      payment.settleShipmentCod(
        o.id,
        shipment.id,
        140000,
        "COD-FLOW-1",
        "accountant",
      ),
      /giao thành công/,
    );

    // Shipper chụp ảnh POD xác nhận giao → DELIVERED + COD PAID (chưa đối soát).
    await orders.addDeliveryProof(
      o.id,
      { photoUrls: ["http://local.test/pod-flow.jpg"], note: "Đã giao tận tay" },
      shipperB.id,
    );
    const delivered = await db.order.findUnique({ where: { id: o.id } });
    assert.equal(delivered.status, "DELIVERED");
    assert.equal(delivered.shippingStatus, "delivered");
    const proof = await db.deliveryProof.findFirst({
      where: { orderId: o.id },
    });
    assert.equal(proof.capturedBy, shipperB.id);
    shipment = await db.orderShipment.findUnique({
      where: { id: shipment.id },
    });
    assert.equal(shipment.shippingStatus, "delivered");
    pay = await db.payment.findFirst({ where: { orderId: o.id } });
    assert.equal(pay.status, "PAID");
    assert.equal(pay.settledAmount, 0n);

    // Đối soát COD theo kiện: idempotent theo chứng từ, chặn vượt số còn lại.
    const settled = await payment.settleShipmentCod(
      o.id,
      shipment.id,
      140000,
      "COD-FLOW-1",
      "accountant",
    );
    assert.equal(settled.shipment.codSettledAmount, 140000n);
    assert.equal(settled.payment.settledAmount, 140000n);
    const replay = await payment.settleShipmentCod(
      o.id,
      shipment.id,
      140000,
      "COD-FLOW-1",
      "accountant",
    );
    assert.equal(replay.shipment.codSettledAmount, 140000n);
    assert.equal(replay.payment.settledAmount, 140000n);
    await assert.rejects(
      payment.settleShipmentCod(
        o.id,
        shipment.id,
        1,
        "COD-FLOW-2",
        "accountant",
      ),
      /vượt/,
    );

    // Khách xác nhận đã nhận hàng → COMPLETED, cộng điểm đúng 1 lần.
    const done = await orders.confirmReceipt(o.id, user.id, "USER");
    assert.equal(done.status, "COMPLETED");
    const lots = await db.loyaltyPointLot.findMany({
      where: { orderId: o.id },
    });
    assert.equal(lots.length, 1);
    const events = await db.shipmentEvent.findMany({
      where: { orderId: o.id },
      orderBy: { createdAt: "asc" },
    });
    assert.ok(events.some((e) => e.status === "delivering"));
    assert.ok(events.some((e) => e.status === "delivered"));
    assert.ok(events.some((e) => e.status === "pod"));
    assert.ok(events.some((e) => e.status === "customer_confirmed"));

    // Hóa đơn nội bộ xuất được sau khi đơn đã thanh toán/giao xong.
    const invoice = await orders.getOrderInvoice(o.id);
    assert.equal(invoice.orderStatus, "COMPLETED");
    assert.ok(invoice.invoiceNumber);
    assert.equal(invoice.summary.total, 140000);

    const history = await db.orderStatusHistory.findMany({
      where: { orderId: o.id },
      orderBy: { createdAt: "asc" },
    });
    const transitions = history.map((h) => `${h.fromStatus}->${h.toStatus}`);
    for (const expected of [
      "PENDING->PROCESSING",
      "PROCESSING->CONFIRMED",
      "CONFIRMED->SHIPPING",
      "SHIPPING->DELIVERED",
      "DELIVERED->COMPLETED",
    ]) {
      assert.ok(transitions.includes(expected), `missing ${expected}`);
    }
  } finally {
    shipping.createGhnOrder = originalCreate;
    shipping.printGhnOrder = originalPrint;
    shipping.cancelGhnOrder = originalCancel;
  }
});

test("P2: handover requires an active shipper; local upload fallback stores and deletes POD images", async () => {
  const o = await place();
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" }, "admin");
  await assert.rejects(
    orders.handoverToShipper(o.id, undefined, "admin"),
    /Chưa có shipper/,
  );
  const inactive = await shippers.createShipper({
    email: "off@integrity.test",
    password: "Shipper123!",
    name: "Off",
    phone: "0903333333",
    vehiclePlate: "29A-33333",
    isActive: false,
  });
  await assert.rejects(
    orders.handoverToShipper(o.id, inactive.id, "admin"),
    /ngừng hoạt động/,
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-upload-"));
  try {
    const cs = new CloudinaryService(
      new ConfigService({
        LOCAL_UPLOAD_DIR: tmp,
        API_PUBLIC_URL: "http://127.0.0.1:3106",
      }),
    );
    const file = {
      buffer: Buffer.from("fake-png-bytes"),
      mimetype: "image/png",
      size: 14,
      originalname: "pod.png",
    };
    const up = await cs.uploadImage(file, "pod");
    assert.match(up.url, /^http:\/\/127\.0\.0\.1:3106\/uploads\/pod\//);
    const stored = path.join(tmp, up.publicId.replace(/^local:/, ""));
    assert.ok(fs.existsSync(stored));
    await cs.deleteImage(up.publicId);
    assert.ok(!fs.existsSync(stored));
    await assert.rejects(
      cs.uploadImage({ ...file, mimetype: "application/pdf" }, "pod"),
      /Chỉ chấp nhận/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("P2: cancelling a confirmed order cancels its GHN waybill and shipment", async () => {
  const originalCreate = shipping.createGhnOrder;
  const originalCancel = shipping.cancelGhnOrder;
  const cancelledCodes = [];
  shipping.createGhnOrder = async () => ({
    orderCode: "GHN-CANCEL-0001",
    fee: 30000,
    expectedDelivery: null,
    metadata: {},
  });
  shipping.cancelGhnOrder = async (codes) => {
    cancelledCodes.push(...codes);
    return true;
  };
  try {
    const o = await place();
    await orders.updateOrderStatus(o.id, { status: "PROCESSING" }, "admin");
    await orders.updateOrderStatus(o.id, { status: "CONFIRMED" }, "admin");
    const shipment = await db.orderShipment.findFirst({
      where: { orderId: o.id },
    });
    assert.equal(shipment.shippingOrderCode, "GHN-CANCEL-0001");
    await orders.cancelOrder(o.id, user.id);
    const cancelled = await db.order.findUnique({ where: { id: o.id } });
    assert.equal(cancelled.status, "CANCELED");
    const after = await db.orderShipment.findUnique({
      where: { id: shipment.id },
    });
    assert.equal(after.shippingStatus, "CANCELLED");
    assert.deepEqual(cancelledCodes, ["GHN-CANCEL-0001"]);
  } finally {
    shipping.createGhnOrder = originalCreate;
    shipping.cancelGhnOrder = originalCancel;
  }
});

test("P2: partial cancel shipment releases only that warehouse and recalculates order/payment", async () => {
  const w2 = await db.warehouse.create({
    data: { name: "Kho hủy", code: crypto.randomUUID(), ghnDistrictId: 1456, ghnShopId: 889 },
  });
  const mainInv = await db.warehouseInventory.findFirst({
    where: { warehouseId: warehouse.id, variantId: variant.id },
  });
  await db.warehouseInventory.update({ where: { id: mainInv.id }, data: { quantity: 7 } });
  await db.warehouseInventory.create({
    data: { warehouseId: w2.id, variantId: variant.id, quantity: 3 },
  });
  await db.variant.update({ where: { id: variant.id }, data: { stock: 10 } });
  await db.cartItem.updateMany({ data: { quantity: 10 } });
  const base = dto();
  const o = await orders.createOrder(
    { ...base, totals: { ...base.totals, shippingFee: 60000, total: 1160000 } },
    user.id,
  );
  const shipment = await db.orderShipment.findFirst({
    where: { orderId: o.id, warehouseId: w2.id },
  });
  await orders.cancelShipment(o.id, shipment.id, "admin");
  const updated = await db.order.findUnique({ where: { id: o.id } });
  assert.equal(updated.total, 800000n);
  assert.equal(updated.shippingFee, 30000n);
  assert.equal(updated.vatAmount, 70000n);
  const item = await db.orderItem.findFirst({ where: { orderId: o.id } });
  assert.equal(item.quantity, 7);
  const canceledAlloc = await db.orderStockAllocation.findFirst({
    where: { orderId: o.id, warehouseId: w2.id },
  });
  assert.equal(canceledAlloc.status, "RELEASED");
  const otherShipment = await db.orderShipment.findFirst({
    where: { orderId: o.id, warehouseId: warehouse.id },
  });
  await assert.rejects(
    orders.cancelShipment(o.id, otherShipment.id, "admin"),
    /cuối cùng/,
  );
});

test("P2: heavy/oversize cart can request manual shipping quote and checkout with approved fee", async () => {
  await db.variant.update({
    where: { id: variant.id },
    data: { weightGrams: 25000 },
  });
  await assert.rejects(
    shipping.quoteCart(user.id, cart.id, { toDistrictId: 1, toWardCode: "1" }),
    /cồng kềnh/,
  );
  const req = await shipping.requestManualQuote(user.id, cart.id, {
    address: "12 Test",
    districtId: 1,
    wardCode: "1",
  });
  assert.equal(req.status, "PENDING");
  const approved = await shipping.reviewManualQuote(
    req.id,
    { action: "approve", fee: 120000, note: "phí hàng nặng" },
    user.id,
  );
  assert.equal(approved.status, "APPROVED");
  assert.equal(approved.quotedFee, 120000);
  const base = dto();
  const o = await orders.createOrder(
    {
      ...base,
      shippingQuoteId: req.id,
      totals: { ...base.totals, shippingFee: 120000, total: 230000 },
    },
    user.id,
  );
  assert.equal(o.shippingFee, 120000);
  assert.equal(o.total, 230000);
  const used = await db.manualShippingQuote.findUnique({
    where: { id: req.id },
  });
  assert.equal(used.status, "USED");
  assert.equal(used.orderId, o.id);
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" });
  await orders.updateOrderStatus(o.id, { status: "CONFIRMED" });
  const shipments = await db.orderShipment.findMany({
    where: { orderId: o.id },
  });
  assert.equal(shipments[0].parcel, null);
  assert.equal(shipments[0].shippingOrderCode, null);
  await assert.rejects(
    shipping.reviewManualQuote(
      req.id,
      { action: "approve", fee: 1000 },
      user.id,
    ),
    /đã được xử lý/,
  );
});

test("P2: required serials block shipping without serials; sold serial has warranty lookup", async () => {
  await db.variant.update({
    where: { id: variant.id },
    data: { serialRequired: true, warrantyMonths: 6 },
  });
  const o = await place();
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" });
  await assert.rejects(
    orders.updateOrderStatus(o.id, { status: "SHIPPING" }),
    /serial/,
  );
  const lot = await db.lot.create({
    data: {
      code: crypto.randomUUID(),
      warehouseId: warehouse.id,
      variantId: variant.id,
      quantity: 10,
      initialQty: 10,
    },
  });
  await db.serialNumber.create({
    data: { serial: "SER-W-1", variantId: variant.id, lotId: lot.id },
  });
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" });
  const ser = await db.serialNumber.findUnique({
    where: { serial: "SER-W-1" },
  });
  assert.equal(ser.status, "SOLD");
  assert.ok(ser.soldAt && ser.warrantyUntil && ser.warrantyUntil > new Date());
  const info = await orders.lookupSerialWarranty("SER-W-1", {
    userId: user.id,
    role: "USER",
  });
  assert.equal(info.orderCode, o.code);
  assert.equal(info.warrantyActive, true);
  await assert.rejects(
    orders.lookupSerialWarranty("SER-W-1", { userId: other.id, role: "USER" }),
    /quyền/,
  );
  const adminInfo = await orders.lookupSerialWarranty("SER-W-1", {
    userId: other.id,
    role: "ADMIN",
  });
  assert.equal(adminInfo.serial, "SER-W-1");
});

test("P0: wallet-paid orders do not award points before delivery; cancel never farms points", async () => {
  await wallet.credit(user.id, 200000, "fund-for-points");
  const o = await place({ useWalletAmount: 140000 });
  assert.equal(o.status, "PAID");
  let u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 0);
  await orders.cancelOrder(o.id, user.id);
  u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 0);
  assert.equal(
    (await db.wallet.findUnique({ where: { userId: user.id } })).balance,
    200000n,
  );
  await db.cartItem.create({
    data: { cartId: cart.id, variantId: variant.id, quantity: 1 },
  });
  const deliveredOrder = await delivered();
  u = await db.user.findUnique({ where: { id: user.id } });
  assert.ok(u.loyaltyPoints > 0);
  await completeRefund(deliveredOrder, 140000);
  u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 0);
  assert.equal(
    await db.loyaltyTransaction.count({
      where: { orderId: deliveredOrder.id, amount: { lt: 0 } },
    }),
    1,
  );
});

test("P0: GHN shipment fee is re-quoted with warehouse origin and parcel dimensions", async () => {
  const svc = new ShippingService(
    new ConfigService({ GHN_TOKEN: "ghn-test-token" }),
    db,
  );
  let quoted;
  svc.calculateFee = async (dto) => {
    quoted = dto;
    return { fee: 30000, breakdown: {} };
  };
  const realFetch = global.fetch;
  let createCalled = false;
  let sentBody;
  global.fetch = async (_url, options) => {
    createCalled = true;
    sentBody = JSON.parse(options.body);
    return new Response(
      JSON.stringify({
        code: 200,
        data: { order_code: "G1", leadtime: null },
      }),
      { status: 200 },
    );
  };
  const order = {
    id: "o1",
    code: "ORD-TEST",
    total: 140000n,
    parcel: { weight: 500, length: 20, width: 15, height: 10 },
    fromDistrictId: 3,
    shopId: 4,
    shippingAddress: {
      fullName: "A",
      phone: "0900000000",
      address: "x",
      districtId: 1,
      wardCode: "1",
    },
    payments: [],
    items: [],
  };
  try {
    const result = await svc.createGhnOrder(order);
    assert.equal(result.fee, 30000);
    assert.equal(quoted.fromDistrictId, 3);
    assert.equal(quoted.shopId, 4);
    assert.equal(quoted.length, 20);
    assert.equal(quoted.width, 15);
    assert.equal(quoted.height, 10);
    assert.equal(sentBody.from_district_id, 3);
    createCalled = false;
    svc.calculateFee = async () => {
      throw new Error("fee temporarily down");
    };
    await assert.rejects(svc.createGhnOrder(order), /fee temporarily down/);
    assert.equal(createCalled, false);
  } finally {
    global.fetch = realFetch;
  }
});

test("HTTP application wiring protects cart, order-code lookup, payments and administrative routes", async () => {
  const { NestFactory } = require("@nestjs/core");
  const { ValidationPipe } = require("@nestjs/common");
  const { AppModule } = require("../dist/src/app.module");
  const request = require("supertest");
  const { SignJWT } = await import("jose");
  const jwt = await new SignJWT({ role: "USER" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(other.id)
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.JWT_SECRET));
  const o = await place();
  const app = await NestFactory.create(AppModule, {
    abortOnError: false,
    rawBody: true,
    logger: false,
  });
  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  try {
    await app.init();
    const http = request(app.getHttpServer());
    await http.get(`/api/cart/${user.id}`).expect(403);
    await http
      .get(`/api/cart/${user.id}`)
      .set("Authorization", `Bearer ${jwt}`)
      .expect(403);
    await http
      .get(`/api/orders/code/${o.code}`)
      .set("Authorization", `Bearer ${jwt}`)
      .expect(403);
    await http.get(`/api/payment/order/${o.id}`).expect(403);
    await http.post(`/api/payment/cod/${o.id}`).expect(403);
    await http
      .get(`/api/users/${user.id}`)
      .set("Authorization", `Bearer ${jwt}`)
      .expect(403);
    await http
      .patch(`/api/users/me/avatar/${user.id}`)
      .send({ avatarUrl: "https://example.test/avatar.png" })
      .expect(403);
    await http.post(`/api/payment/vnpay/${o.id}`).expect(403);
    await http
      .get("/api/payment/reconciliation")
      .set("Authorization", `Bearer ${jwt}`)
      .expect(403);
    await http
      .post(`/api/orders/${o.id}/stock-returns`)
      .set("Authorization", `Bearer ${jwt}`)
      .send({})
      .expect(403);
    await http
      .post("/api/vouchers")
      .send({
        code: "PUBLIC-FREE",
        title: "should not be public",
        type: "FIXED",
        value: 1000000,
      })
      .expect(403);
    await http.post("/api/admin/cloud-images/upload").expect(403);
    await http.post("/api/admin/images/sync").expect(403);
    await http
      .post("/api/reviews")
      .send({ productId: "x", rating: 5 })
      .expect(403);
    await http.get("/api/wishlist").expect(403);
    await http.get("/api/compare").expect(403);
    await http.get("/api/auth/1").expect(404);
    await http.delete("/api/auth/1").expect(404);
    await http.get("/api/health/ready").expect(200, { status: "ready" });
    await http.get("/api").expect(200, { status: "ok", service: "MegaMart" });
    await http
      .post("/api/orders")
      .set("Authorization", `Bearer ${jwt}`)
      .send({
        ...dto(),
        totals: { subtotal: 1, tax: 1, total: 1, discount: "invalid" },
      })
      .expect(400);
  } finally {
    await app.close();
  }
});

test("F10: GHN retries resume a failed order update even when its timeline event already exists", async () => {
  const o = await shipped();
  const old = process.env.GHN_WEBHOOK_STATUS_SYNC;
  process.env.GHN_WEBHOOK_STATUS_SYNC = "true";
  const payload = {
    clientCode: o.code,
    status: "delivered",
    occurredAt: new Date().toISOString(),
    raw: { Status: "delivered" },
  };
  await db.$executeRawUnsafe(
    `CREATE FUNCTION integrity_fail_delivery() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."status" = 'DELIVERED' THEN RAISE EXCEPTION 'delivery temporarily unavailable'; END IF; RETURN NEW; END $$`,
  );
  await db.$executeRawUnsafe(
    `CREATE TRIGGER integrity_delivery_fault BEFORE UPDATE ON "Order" FOR EACH ROW EXECUTE FUNCTION integrity_fail_delivery()`,
  );
  try {
    await assert.rejects(orders.applyGhnWebhookStatus(payload), /temporarily/);
  } finally {
    await db.$executeRawUnsafe(
      'DROP TRIGGER integrity_delivery_fault ON "Order"',
    );
    await db.$executeRawUnsafe("DROP FUNCTION integrity_fail_delivery()");
  }
  try {
    assert.equal(
      (await db.order.findUnique({ where: { id: o.id } })).status,
      "SHIPPING",
    );
    await orders.applyGhnWebhookStatus(payload);
    assert.equal(
      (await db.order.findUnique({ where: { id: o.id } })).status,
      "DELIVERED",
    );
    assert.equal(
      await db.shipmentEvent.count({
        where: { orderId: o.id, status: "delivered" },
      }),
      1,
    );
    assert.equal(
      (await db.variant.findUnique({ where: { id: variant.id } })).stock,
      9,
    );
  } finally {
    if (old === undefined) delete process.env.GHN_WEBHOOK_STATUS_SYNC;
    else process.env.GHN_WEBHOOK_STATUS_SYNC = old;
  }
});

test("F06: SePay pending/timeout never means completed; v2 Bearer contract and status polling", async () => {
  const {
    SepayRefundProvider,
  } = require("../dist/src/modules/refund/providers/sepay-refund.provider");
  const provider = new SepayRefundProvider(
    new ConfigService({
      SEPAY_REFUND_ENABLED: "true",
      SEPAY_API_TOKEN: "test-bearer",
      SEPAY_BANK_ACCOUNT_ID: "account-uuid",
      SEPAY_API_BASE_URL: "https://example.invalid",
    }),
    db,
  );
  const request = {
    id: "refund-test",
    amount: 10000n,
    idempotencyKey: "refund-stable-key",
    status: "PROCESSING",
  };
  const order = {
    payments: [{ provider: "BANK_TRANSFER", status: "PAID", raw: { id: 123 } }],
  };
  const realFetch = global.fetch;
  let calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(
      JSON.stringify({
        status: "success",
        data: {
          refund_id: "RF-test",
          status: "pending",
          amount: 10000,
          currency: "VND",
        },
      }),
      { status: 200 },
    );
  };
  try {
    const pending = await provider.refund({
      request,
      order,
      payments: order.payments,
    });
    assert.equal(pending.status, "PROCESSING");
    assert.equal(pending.externalRefundId, "RF-test");
    assert.equal(calls[0].options.headers.Authorization, "Bearer test-bearer");
    assert.deepEqual(JSON.parse(calls[0].options.body), {
      refund_amount: 10000,
    });
    assert.equal(
      calls[0].options.headers["X-Idempotency-Key"],
      "refund-stable-key",
    );
    global.fetch = async (url, options) => {
      calls.push({ url, options });
      return new Response(
        JSON.stringify({
          status: "success",
          data: {
            refund_id: "RF-test",
            status: "succeeded",
            amount: 10000,
            currency: "VND",
          },
        }),
        { status: 200 },
      );
    };
    const done = await provider.refund({
      request: {
        ...request,
        resumed: true,
        externalRefundId: "RF-test",
        rawResponse: pending.rawResponse,
      },
      order,
      payments: order.payments,
    });
    assert.equal(done.status, "COMPLETED");
    assert.equal(calls[1].options.method, "GET");
    assert.match(
      calls[1].url,
      /bank-accounts\/account-uuid\/refunds\/RF-test$/,
    );
    global.fetch = async () => {
      throw new Error("network timeout");
    };
    const unknown = await provider.refund({
      request,
      order,
      payments: order.payments,
    });
    assert.equal(unknown.status, "PROCESSING");
    assert.equal(unknown.channel, "SEPAY");
    assert.ok(!unknown.needsManualFallback);
  } finally {
    global.fetch = realFetch;
  }
});

test("P2: VNPay/MoMo refund providers stay off by default, sign requests and handle pending result", async () => {
  const {
    VnpayRefundProvider,
  } = require("../dist/src/modules/refund/providers/vnpay-refund.provider");
  const {
    MomoRefundProvider,
  } = require("../dist/src/modules/refund/providers/momo-refund.provider");
  const request = {
    id: "refund-vn-1",
    idempotencyKey: "refund-key-vn-1",
    amount: 70000n,
    status: "PROCESSING",
  };
  const order = {
    code: "ORDVN1",
    payments: [
      {
        provider: "VNPAY",
        status: "PAID",
        amount: 140000n,
        raw: { vnp_TransactionNo: "VNP123", vnp_TxnRef: "ORDVN1" },
      },
    ],
  };
  const offVn = new VnpayRefundProvider(new ConfigService({}));
  const offRes = await offVn.refund({ request, order, payments: order.payments });
  assert.equal(offRes.status, "APPROVED");
  assert.equal(offRes.channel, "MANUAL");
  assert.equal(offRes.needsManualFallback, true);

  const onVn = new VnpayRefundProvider(
    new ConfigService({
      VNPAY_REFUND_ENABLED: "true",
      VNPAY_TMN_CODE: "E2ETMN",
      VNPAY_HASH_SECRET: "e2e-vnpay-secret",
      VNPAY_REFUND_API_URL: "https://example.invalid/vnpay-refund",
    }),
  );
  const realFetch = global.fetch;
  let captured;
  global.fetch = async (url, init) => {
    captured = { url, body: JSON.parse(init.body) };
    return new Response(
      JSON.stringify({ vnp_ResponseCode: "00", vnp_Message: "ok" }),
      { status: 200 },
    );
  };
  try {
    const ok = await onVn.refund({ request, order, payments: order.payments });
    assert.equal(ok.status, "COMPLETED");
    assert.equal(ok.channel, "VNPAY");
    assert.equal(captured.body.vnp_Amount, "7000000");
    assert.equal(captured.body.vnp_TransactionType, "02");
    assert.equal(captured.body.vnp_TransactionNo, "VNP123");
    assert.match(captured.body.vnp_SecureHash, /^[a-f0-9]{128}$/);
    global.fetch = async () =>
      new Response(
        JSON.stringify({ vnp_ResponseCode: "57", vnp_Message: "invalid" }),
        { status: 200 },
      );
    const failed = await onVn.refund({ request, order, payments: order.payments });
    assert.equal(failed.status, "FAILED");
    global.fetch = async () => {
      throw new Error("timeout");
    };
    const uncertain = await onVn.refund({ request, order, payments: order.payments });
    assert.equal(uncertain.status, "PROCESSING");
  } finally {
    global.fetch = realFetch;
  }

  const momoOrder = {
    code: "ORDMM1",
    payments: [
      { provider: "MOMO", status: "PAID", amount: 100000n, raw: { transId: "MM123" } },
    ],
  };
  const momo = new MomoRefundProvider(
    new ConfigService({
      MOMO_REFUND_ENABLED: "true",
      MOMO_PARTNER_CODE: "MOMOE2E",
      MOMO_ACCESS_KEY: "access",
      MOMO_SECRET_KEY: "secret",
      MOMO_REFUND_URL: "https://example.invalid/momo-refund",
    }),
  );
  global.fetch = async (url, init) => {
    captured = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ resultCode: 0, transId: "MMR1" }), {
      status: 200,
    });
  };
  try {
    const ok = await momo.refund({
      request: { ...request, id: "refund-mm-1", amount: 100000n },
      order: momoOrder,
      payments: momoOrder.payments,
    });
    assert.equal(ok.status, "COMPLETED");
    assert.equal(captured.body.transId, "MM123");
    assert.match(captured.body.signature, /^[a-f0-9]{64}$/);
  } finally {
    global.fetch = realFetch;
  }
});

test("F04: warehouse transfer moves lot and serial locations without changing total stock", async () => {
  const destination = await db.warehouse.create({
    data: {
      name: "Destination",
      code: crypto.randomUUID(),
      ghnDistrictId: 2,
      ghnShopId: 2,
    },
  });
  const lot = await db.lot.create({
    data: {
      code: crypto.randomUUID(),
      warehouseId: warehouse.id,
      variantId: variant.id,
      quantity: 10,
      initialQty: 10,
    },
  });
  await db.serialNumber.createMany({
    data: ["TR-1", "TR-2"].map((serial) => ({
      serial,
      variantId: variant.id,
      lotId: lot.id,
    })),
  });
  const m = await inventory.createStockMovement(
    {
      type: "TRANSFER_OUT",
      warehouseId: warehouse.id,
      toWarehouseId: destination.id,
      items: [{ variantId: variant.id, quantity: 2 }],
    },
    user.id,
  );
  await inventory.completeStockMovement(m.id);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    10,
  );
  assert.equal(
    (
      await db.warehouseInventory.findUnique({
        where: {
          warehouseId_variantId: {
            warehouseId: warehouse.id,
            variantId: variant.id,
          },
        },
      })
    ).quantity,
    8,
  );
  assert.equal(
    (
      await db.warehouseInventory.findUnique({
        where: {
          warehouseId_variantId: {
            warehouseId: destination.id,
            variantId: variant.id,
          },
        },
      })
    ).quantity,
    2,
  );
  assert.equal(
    (await db.lot.findFirst({ where: { warehouseId: destination.id } }))
      .quantity,
    2,
  );
  assert.equal(
    await db.serialNumber.count({
      where: { lot: { warehouseId: destination.id } },
    }),
    2,
  );
});
test("F05: QC cannot remove an original expiry date from returned stock", async () => {
  const lot = await db.lot.create({
    data: {
      code: crypto.randomUUID(),
      warehouseId: warehouse.id,
      variantId: variant.id,
      quantity: 10,
      initialQty: 10,
      expiryDate: new Date(Date.now() + 86400000),
    },
  });
  const o = await delivered();
  const a = await db.orderStockAllocation.findFirst({
    where: { orderId: o.id },
  });
  await db.lot.update({
    where: { id: lot.id },
    data: { expiryDate: new Date(Date.now() - 86400000) },
  });
  await assert.rejects(
    orders.receiveReturn(
      o.id,
      {
        allocationId: a.id,
        quantity: 1,
        disposition: "SELLABLE",
        note: "QC",
        idempotencyKey: crypto.randomUUID(),
      },
      "admin",
    ),
    /hết hạn/,
  );
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    9,
  );
});


test("P2: refund by order line computes discount/tax value and blocks over-refund", async () => {
  const product = await db.product.findFirst();
  await db.product.update({ where: { id: product.id }, data: { taxRate: 10 } });
  await db.cartItem.updateMany({ data: { quantity: 2 } });
  const o = await place();
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" }, "admin");
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" }, "admin");
  await orders.updateOrderStatus(o.id, { status: "DELIVERED" }, "admin");
  const item = await db.orderItem.findFirst({ where: { orderId: o.id } });
  const req = await orders.requestRefund(
    o.id,
    {
      reason: "Hoàn 1 sản phẩm lỗi",
      items: [{ orderItemId: item.id, quantity: 1 }],
      idempotencyKey: crypto.randomUUID(),
    },
    user.id,
  );
  assert.equal(req.amount, 110000n);
  const list = await orders.listRefundRequests(o.id);
  assert.equal(list[0].items.length, 1);
  assert.equal(list[0].items[0].quantity, 1);
  assert.equal(list[0].items[0].amount, 110000n);
  await assert.rejects(
    orders.requestRefund(
      o.id,
      {
        reason: "Vượt số lượng",
        items: [{ orderItemId: item.id, quantity: 2 }],
        idempotencyKey: crypto.randomUUID(),
      },
      user.id,
    ),
    /vượt/i,
  );
  await orders.reviewRefund(req.id, { action: "approve" }, "admin");
  const done = await orders.reviewRefund(
    req.id,
    { action: "complete" },
    "admin",
  );
  assert.equal(done.status, "COMPLETED");
  const pay = await db.payment.findFirst({ where: { orderId: o.id } });
  assert.equal(pay.refundedAmount, 110000n);
  assert.equal(pay.status, "PAID");
});

test("P2: exchange request links two-way replacement order, receives stock and completes", async () => {
  const o = await place();
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" }, "admin");
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" }, "admin");
  await orders.updateOrderStatus(o.id, { status: "DELIVERED" }, "admin");
  const ex = await orders.createExchangeRequest(
    o.id,
    {
      reason: "Đổi máy mới cùng loại",
      returnItems: [{ variantId: variant.id, quantity: 1 }],
      replacementItems: [{ variantId: variant.id, quantity: 1 }],
      idempotencyKey: crypto.randomUUID(),
    },
    user.id,
  );
  assert.equal(ex.status, "REQUESTED");
  const approved = await orders.reviewExchange(
    ex.id,
    { action: "approve" },
    "admin",
  );
  assert.equal(approved.status, "APPROVED");
  assert.ok(approved.replacementOrderId);
  const rep = await db.order.findUnique({
    where: { id: approved.replacementOrderId },
    include: { items: true, payments: true, shipments: true },
  });
  assert.equal(rep.status, "CONFIRMED");
  assert.equal(rep.total, 0n);
  assert.equal(rep.items[0].price, 0n);
  assert.equal(rep.payments[0].status, "PAID");
  assert.equal(rep.shipments.length, 1);
  const repAlloc = await db.orderStockAllocation.findFirst({
    where: { orderId: rep.id },
  });
  assert.equal(repAlloc.status, "RESERVED");
  // Không thể đổi trùng khi yêu cầu trước đang chờ nhận.
  await assert.rejects(
    orders.createExchangeRequest(
      o.id,
      {
        reason: "Đổi trùng",
        returnItems: [{ variantId: variant.id, quantity: 1 }],
        replacementItems: [{ variantId: variant.id, quantity: 1 }],
        idempotencyKey: crypto.randomUUID(),
      },
      user.id,
    ),
    /vượt/i,
  );
  const origAlloc = await db.orderStockAllocation.findFirst({
    where: { orderId: o.id },
  });
  const received = await orders.receiveExchange(
    ex.id,
    {
      allocations: [
        {
          allocationId: origAlloc.id,
          quantity: 1,
          disposition: "SELLABLE",
        },
      ],
      note: "QC hàng đổi trả tốt",
      idempotencyKey: crypto.randomUUID(),
    },
    "admin",
  );
  assert.equal(received.exchange.status, "RECEIVED");
  const inv = await db.warehouseInventory.findFirst({
    where: { warehouseId: warehouse.id, variantId: variant.id },
  });
  assert.equal(inv.quantity, 10);
  await orders.updateOrderStatus(rep.id, { status: "SHIPPING" }, "admin");
  let repExchange = (await orders.listExchangesForOrder(rep.id))[0];
  assert.equal(repExchange.status, "SHIPPED");
  await orders.updateOrderStatus(rep.id, { status: "DELIVERED" }, "admin");
  repExchange = (await orders.listExchangesForOrder(rep.id))[0];
  assert.equal(repExchange.status, "COMPLETED");
  const origExchange = (await orders.listExchangesForOrder(o.id))[0];
  assert.equal(origExchange.replacementOrder.id, rep.id);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    9,
  );
});

test("P2: aggregated COD remittance allocates lump sum across multiple parcels idempotently", async () => {
  const originalCreate = shipping.createGhnOrder;
  let seq = 0;
  shipping.createGhnOrder = async (input) => ({
    orderCode: `GHN-BATCH-${++seq}`,
    fee: 30000,
    expectedDelivery: null,
    metadata: { mock: true },
  });
  try {
    const w2 = await db.warehouse.create({
      data: {
        name: "Kho batch 2",
        code: crypto.randomUUID(),
        ghnDistrictId: 1457,
        ghnShopId: 890,
      },
    });
    const mainInv = await db.warehouseInventory.findFirst({
      where: { warehouseId: warehouse.id, variantId: variant.id },
    });
    await db.warehouseInventory.update({
      where: { id: mainInv.id },
      data: { quantity: 7 },
    });
    await db.warehouseInventory.create({
      data: { warehouseId: w2.id, variantId: variant.id, quantity: 8 },
    });
    await db.variant.update({ where: { id: variant.id }, data: { stock: 15 } });
    await db.cartItem.updateMany({ data: { quantity: 10 } });
    const base = dto();
    const o = await place({
      totals: { ...base.totals, shippingFee: 60000, total: 1160000 },
    });
    const total = BigInt((await db.order.findUnique({ where: { id: o.id } })).total);
    assert.equal(total, 1160000n);
    await orders.updateOrderStatus(o.id, { status: "PROCESSING" }, "admin");
    await orders.updateOrderStatus(o.id, { status: "CONFIRMED" }, "admin");
    let shipments = await db.orderShipment.findMany({
      where: { orderId: o.id },
      orderBy: { sequence: "asc" },
    });
    assert.equal(shipments.length, 2);
    assert.equal(shipments[0].codAmount + shipments[1].codAmount, total);
    await orders.updateOrderStatus(o.id, { status: "SHIPPING" }, "admin");
    await orders.updateOrderStatus(o.id, { status: "DELIVERED" }, "admin");
    const remit = await payment.createCodRemittance(
      {
        reference: "BATCH-COD-001",
        amount: Number(total),
        note: "Carrier chuyển gộp 2 kiện",
      },
      "accountant",
    );
    assert.equal(remit.allocations.length, 2);
    assert.equal(
      remit.allocations.reduce((s, a) => s + a.amount, 0n),
      total,
    );
    assert.equal(remit.allocatedAmount, total);
    const pay = (await db.payment.findFirst({ where: { orderId: o.id } }));
    assert.equal(pay.settledAmount, total);
    const after = await db.orderShipment.findMany({
      where: { orderId: o.id },
    });
    assert.ok(after.every((s) => s.codSettledAmount === s.codAmount));
    const replay = await payment.createCodRemittance(
      { reference: "BATCH-COD-001", amount: Number(total) },
      "accountant",
    );
    assert.equal(replay.id, remit.id);
    await assert.rejects(
      payment.createCodRemittance(
        { reference: "BATCH-COD-001", amount: Number(total) - 1 },
        "accountant",
      ),
      /số tiền khác/,
    );
    await assert.rejects(
      payment.createCodRemittance(
        { reference: "BATCH-COD-002", amount: Number(total) + 1 },
        "accountant",
      ),
      /vượt COD/,
    );
  } finally {
    shipping.createGhnOrder = originalCreate;
  }
});

test("P2: cancelling a picked-up parcel restores stock, recalculates COD and keeps order SHIPPING", async () => {
  const w2 = await db.warehouse.create({
    data: {
      name: "Kho hủy sau lấy hàng",
      code: crypto.randomUUID(),
      ghnDistrictId: 1458,
      ghnShopId: 891,
    },
  });
  const mainInv = await db.warehouseInventory.findFirst({
    where: { warehouseId: warehouse.id, variantId: variant.id },
  });
  await db.warehouseInventory.update({
    where: { id: mainInv.id },
    data: { quantity: 7 },
  });
  await db.warehouseInventory.create({
    data: { warehouseId: w2.id, variantId: variant.id, quantity: 3 },
  });
  await db.variant.update({ where: { id: variant.id }, data: { stock: 10 } });
  await db.cartItem.updateMany({ data: { quantity: 10 } });
  const base = dto();
  const o = await place({
    totals: { ...base.totals, shippingFee: 60000, total: 1160000 },
  });
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" }, "admin");
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" }, "admin");
  const allocs = await db.orderStockAllocation.findMany({
    where: { orderId: o.id },
  });
  assert.ok(allocs.every((a) => a.status === "SHIPPED"));
  const shipment = await db.orderShipment.findFirst({
    where: { orderId: o.id, warehouseId: w2.id },
  });
  await orders.cancelShipment(o.id, shipment.id, "admin");
  const updated = await db.order.findUnique({ where: { id: o.id } });
  assert.equal(updated.status, "SHIPPING");
  assert.equal(updated.total, 800000n);
  assert.equal(updated.shippingFee, 30000n);
  const pay = await db.payment.findFirst({ where: { orderId: o.id } });
  assert.equal(pay.amount, 800000n);
  assert.equal(pay.status, "PENDING");
  const back = await db.warehouseInventory.findFirst({
    where: { warehouseId: w2.id, variantId: variant.id },
  });
  assert.equal(back.quantity, 3);
  const w2Alloc = await db.orderStockAllocation.findFirst({
    where: { orderId: o.id, warehouseId: w2.id },
  });
  assert.equal(w2Alloc.returnedQuantity, 3);
  assert.equal(
    (await db.variant.findUnique({ where: { id: variant.id } })).stock,
    3,
  );
});

test("P2: partial return + partial refund + exchange + freeship voucher revokes points and releases voucher only when fully refunded", async () => {
  const prod = await db.product.findFirst();
  await db.product.update({ where: { id: prod.id }, data: { taxRate: 0 } });
  await db.voucher.create({
    data: {
      code: "FREE30",
      title: "Freeship 30k",
      type: "FREESHIP",
      value: 30000,
      usageLimit: 5,
      active: true,
    },
  });
  await db.cartItem.updateMany({ data: { quantity: 3 } });
  const o = await place({ voucherCode: "FREE30" });
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" }, "admin");
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" }, "admin");
  await orders.updateOrderStatus(o.id, { status: "DELIVERED" }, "admin");
  let u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 30);
  let voucher = await db.voucher.findUnique({ where: { code: "FREE30" } });
  assert.equal(voucher.usedCount, 1);
  const alloc = await db.orderStockAllocation.findFirst({
    where: { orderId: o.id },
  });
  await orders.receiveReturn(
    o.id,
    {
      allocationId: alloc.id,
      quantity: 1,
      disposition: "SELLABLE",
      note: "Trả 1",
      idempotencyKey: crypto.randomUUID(),
    },
    "admin",
  );
  u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 20);
  const item = await db.orderItem.findFirst({ where: { orderId: o.id } });
  const req = await orders.requestRefund(
    o.id,
    {
      reason: "Hoàn 1 dòng",
      method: "WALLET",
      items: [{ orderItemId: item.id, quantity: 1 }],
      idempotencyKey: crypto.randomUUID(),
    },
    user.id,
  );
  await orders.reviewRefund(req.id, { action: "approve" }, "admin");
  await orders.reviewRefund(req.id, { action: "complete" }, "admin");
  let pay = await db.payment.findFirst({ where: { orderId: o.id } });
  assert.equal(pay.refundedAmount, 100000n);
  voucher = await db.voucher.findUnique({ where: { code: "FREE30" } });
  assert.equal(voucher.usedCount, 1);

  const ex = await orders.createExchangeRequest(
    o.id,
    {
      reason: "Đổi 1 sản phẩm còn lại",
      returnItems: [{ variantId: variant.id, quantity: 1 }],
      replacementItems: [{ variantId: variant.id, quantity: 1 }],
      idempotencyKey: crypto.randomUUID(),
    },
    user.id,
  );
  await orders.reviewExchange(ex.id, { action: "approve" }, "admin");
  await orders.receiveExchange(
    ex.id,
    {
      allocations: [
        { allocationId: alloc.id, quantity: 1, disposition: "SELLABLE" },
      ],
      note: "Nhận hàng đổi",
      idempotencyKey: crypto.randomUUID(),
    },
    "admin",
  );
  u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 10);
  voucher = await db.voucher.findUnique({ where: { code: "FREE30" } });
  assert.equal(voucher.usedCount, 1);

  const finalReq = await orders.requestRefund(
    o.id,
    {
      reason: "Hoàn nốt phần còn lại",
      amount: 200000,
      method: "WALLET",
      idempotencyKey: crypto.randomUUID(),
    },
    user.id,
  );
  await orders.reviewRefund(finalReq.id, { action: "approve" }, "admin");
  await orders.reviewRefund(finalReq.id, { action: "complete" }, "admin");
  pay = await db.payment.findFirst({ where: { orderId: o.id } });
  assert.equal(pay.refundedAmount, 300000n);
  assert.equal(pay.status, "REFUNDED");
  const finalOrder = await db.order.findUnique({ where: { id: o.id } });
  assert.equal(finalOrder.status, "REFUNDED");
  voucher = await db.voucher.findUnique({ where: { code: "FREE30" } });
  assert.equal(voucher.usedCount, 0);
  u = await db.user.findUnique({ where: { id: user.id } });
  assert.equal(u.loyaltyPoints, 0);
});

test("P2: e-invoice local signature verifies, HTTP provider mocked; MoMo QR mock + IPN; runtime refund channel toggle; payable export", async () => {
  const { EInvoiceService } = require("../dist/src/modules/orders/einvoice.service");
  process.env.EINVOICE_SIGNING_SECRET = "test-einvoice-secret";
  const o = await place();
  await orders.updateOrderStatus(o.id, { status: "PROCESSING" }, "admin");
  await orders.updateOrderStatus(o.id, { status: "SHIPPING" }, "admin");
  await orders.updateOrderStatus(o.id, { status: "DELIVERED" }, "admin");
  const einvoice = new EInvoiceService(db);
  const issued = await einvoice.issue(o.id, "admin");
  assert.equal(issued.provider, "LOCAL");
  assert.equal(issued.status, "ISSUED");
  const verified = await einvoice.getForOrder(o.id);
  assert.equal(verified.verification.valid, true);
  assert.equal(verified.verification.algorithm, "HMAC-SHA256");

  let settings = await db.settings.findFirst();
  if (!settings) settings = await db.settings.create({ data: {} });
  await db.settings.update({
    where: { id: settings.id },
    data: { eInvoiceProvider: "HTTP" },
  });
  await db.cartItem.create({ data: { cartId: cart.id, variantId: variant.id, quantity: 1 } });
  const o2 = await place();
  await orders.updateOrderStatus(o2.id, { status: "PROCESSING" }, "admin");
  await orders.updateOrderStatus(o2.id, { status: "SHIPPING" }, "admin");
  await orders.updateOrderStatus(o2.id, { status: "DELIVERED" }, "admin");
  const realFetch = global.fetch;
  process.env.EINVOICE_API_URL = "https://einvoice.invalid/create";
  global.fetch = async () =>
    new Response(
      JSON.stringify({
        invoiceNumber: "HD-123",
        taxAuthorityCode: "TAX-1",
        lookupUrl: "https://lookup.invalid/HD-123",
        signature: "provider-signature",
        signedHash: "provider-hash",
      }),
      { status: 200 },
    );
  try {
    const httpInv = await einvoice.issue(o2.id, "admin");
    assert.equal(httpInv.provider, "HTTP");
    assert.equal(httpInv.invoiceNumber, "HD-123");
    assert.equal(httpInv.taxAuthorityCode, "TAX-1");
  } finally {
    global.fetch = realFetch;
    delete process.env.EINVOICE_API_URL;
    await db.settings.update({
      where: { id: settings.id },
      data: { eInvoiceProvider: "LOCAL" },
    });
  }

  // MoMo QR mock + IPN signature
  await db.cartItem.create({ data: { cartId: cart.id, variantId: variant.id, quantity: 1 } });
  const o3 = await place();
  await orders.updatePaymentMethod(o3.id, "MOMO", user.id);
  process.env.MOMO_MOCK = "true";
  process.env.MOMO_ACCESS_KEY = "test-access";
  process.env.MOMO_SECRET_KEY = "test-secret";
  const momo = await payment.createMoMoPayment(o3.id);
  assert.equal(momo.provider, "MOMO");
  assert.equal(momo.mock, true);
  assert.ok(momo.payUrl && momo.qrCodeUrl);
  delete process.env.MOMO_MOCK;
  const pay3 = await db.payment.findFirst({ where: { orderId: o3.id } });
  const ipn = {
    amount: Number(pay3.amount),
    extraData: "",
    message: "Thành công",
    orderId: o3.code,
    orderInfo: "Thanh toan don hang " + o3.code,
    orderType: "momo_wallet",
    partnerCode: "MOMO",
    payType: "qr",
    requestId: momo.requestId,
    responseTime: Date.now(),
    resultCode: 0,
    transId: "MMT123",
  };
  const fields = [
    "amount", "extraData", "message", "orderId", "orderInfo", "orderType",
    "partnerCode", "payType", "requestId", "responseTime", "resultCode", "transId",
  ];
  const rawSig =
    `accessKey=test-access&` + fields.map((f) => `${f}=${ipn[f]}`).join("&");
  ipn.signature = crypto
    .createHmac("sha256", "test-secret")
    .update(rawSig)
    .digest("hex");
  const ipnRes = await payment.handleMoMoIpn(ipn);
  assert.equal(ipnRes.resultCode, 0);
  const paid3 = await db.payment.findFirst({ where: { orderId: o3.id } });
  assert.equal(paid3.status, "PAID");
  const receipt3 = await db.paymentReceipt.findFirst({
    where: { provider: "MOMO", externalId: "MMT123" },
  });
  assert.equal(receipt3.status, "APPLIED");
  delete process.env.MOMO_ACCESS_KEY;
  delete process.env.MOMO_SECRET_KEY;

  // Refund channel runtime toggle
  process.env.SEPAY_API_TOKEN = "test-bearer";
  process.env.SEPAY_BANK_ACCOUNT_ID = "bank-uuid";
  process.env.SEPAY_REFUND_ENABLED = "true";
  const channels = await payment.getRefundChannels();
  assert.equal(
    channels.channels.find((c) => c.code === "SEPAY").ready,
    true,
  );
  const afterOn = await payment.setRefundChannelEnabled("SEPAY", true, "admin");
  assert.equal(
    afterOn.channels.find((c) => c.code === "SEPAY").source,
    "runtime",
  );
  await payment.setRefundChannelEnabled("SEPAY", false, "admin");
  const fallback = await refunds.processRefund(
    { id: "rf-rt", amount: 10000n, channel: "SEPAY", idempotencyKey: "rf-rt" },
    {
      id: o.id,
      userId: user.id,
      payments: [{ provider: "BANK_TRANSFER", status: "PAID", amount: 140000n }],
    },
  );
  assert.equal(fallback.needsManualFallback, true);
  assert.match(fallback.failureReason, /đang tắt/);
  delete process.env.SEPAY_API_TOKEN;
  delete process.env.SEPAY_BANK_ACCOUNT_ID;
  delete process.env.SEPAY_REFUND_ENABLED;

  // Supplier payables pagination/filter + CSV export
  const sup = await db.supplier.create({
    data: { name: "NCC Test", code: "NCC-EXPORT-1" },
  });
  await db.supplierPayable.createMany({
    data: [
      {
        supplierId: sup.id,
        type: "PAYABLE",
        amount: 500000n,
        reference: "PO-001",
        note: "Nhập kho",
        createdBy: "admin",
      },
      {
        supplierId: sup.id,
        type: "PAYMENT",
        amount: -200000n,
        reference: "UNC-001",
        note: "Thanh toán",
        createdBy: "admin",
      },
    ],
  });
  const payablePage = await inventory.getSupplierPayables(sup.id, {
    page: 1,
    limit: 1,
    type: "PAYABLE",
  });
  assert.equal(payablePage.entries.length, 1);
  assert.equal(payablePage.meta.total, 1);
  assert.equal(payablePage.balance, 300000);
  const csv = await inventory.exportSupplierPayablesCsv(sup.id, {});
  assert.match(csv.csv, /PO-001/);
  assert.match(csv.csv, /UNC-001/);
  assert.match(csv.filename, /^cong-no-NCC-EXPORT-1/);
});
