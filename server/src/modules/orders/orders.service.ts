import { OrderStockService } from "./order-stock.service";
import { WebhookInboxService } from "../webhook-inbox/webhook-inbox.service";
import { randomInt, randomUUID } from "crypto";
import {
  Injectable,
  HttpException,
  HttpStatus,
  NotFoundException,
  ForbiddenException,
  Logger,
  Optional,
  Inject,
  forwardRef,
} from "@nestjs/common";
import { PrismaService } from "src/prismaClient/prisma.service";
import { ShippingService } from "../shipping/shipping.service";
import { WalletService } from "../wallet/wallet.service";
import { RefundRouterService } from "../refund/refund-router.service";
import { ShippersService } from "../shippers/shippers.service";
import { LoyaltyService } from "../loyalty/loyalty.service";
import { VoucherService } from "../vouchers/voucher.service";
import { EmailService } from "../email/email.service";
import { CreateOrderDto } from "./dto/create-order.dto";
import { UpdateOrderDto } from "./dto/update-order.dto";
import { OrderResponseDto } from "./dto/order-response.dto";
import { OrderStatus, PaymentStatus } from "@prisma/client";
import {
  AuditLogService,
  AuditAction,
  AuditEntity,
} from "../audit-log/audit-log.service";
import { formatPrice } from "src/utils/price.util";
import {
  claimFlashSaleQuota,
  getActiveFlashSalePrices,
  getFlashAwarePrice,
  getFlashAwareUnitPrice,
  releaseFlashSaleQuota,
} from "src/utils/flash-sale-pricing";
import {
  priceOrderLines,
  resolveVatPercent,
} from "src/utils/order-pricing.util";
import {
  validateTransition,
  shouldReleaseReservation,
  shouldRestoreOnHand,
  canUserCancel,
  getStatusLabel,
  PRE_FULFILLMENT_STATUSES,
} from "./order-status.helper";

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly shippingService: ShippingService,
    private readonly orderStock: OrderStockService,
    private readonly inbox: WebhookInboxService,
    // Optional để không vỡ khi module chưa kịp import trong test cũ
    @Optional()
    @Inject(forwardRef(() => WalletService))
    private readonly walletService?: WalletService,
    @Optional()
    @Inject(forwardRef(() => RefundRouterService))
    private readonly refundRouter?: RefundRouterService,
    @Optional()
    @Inject(forwardRef(() => ShippersService))
    private readonly shippersService?: ShippersService,
    @Optional()
    @Inject(forwardRef(() => LoyaltyService))
    private readonly loyaltyService?: LoyaltyService,
    @Optional()
    @Inject(forwardRef(() => VoucherService))
    private readonly voucherService?: VoucherService,
    @Optional()
    @Inject(forwardRef(() => EmailService))
    private readonly emailService?: EmailService,
  ) {}

  onModuleInit() {
    this.inbox.register("GHN", (payload) =>
      this.applyGhnWebhookStatus(payload),
    );
  }

  // Opaque order codes avoid enumeration and collisions in payment references.
  /**
   * Gán serial IN_STOCK cũ nhất cho đơn (best-effort: hàng legacy không có
   * serial thì thôi, không chặn đặt hàng).
   */
  private async assignSerialsToOrder(
    tx: any,
    orderId: string,
    items: Array<{ variantId: string; quantity: number }>,
  ) {
    for (const item of items) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) continue;
      const serials = await tx.serialNumber.findMany({
        where: { variantId: item.variantId, status: "IN_STOCK" },
        orderBy: [{ status: "asc" }, { createdAt: "desc" }],
        take: item.quantity,
        select: { id: true },
      });
      if (serials.length === 0) continue;
      await tx.serialNumber.updateMany({
        where: { id: { in: serials.map((s: any) => s.id) } },
        data: { status: "SOLD", orderId } as any,
      });
    }
  }

  /** Nhả serial đã gán cho đơn về lại kho (khi hủy/hoàn tồn). */
  private async releaseOrderSerials(tx: any, orderId: string) {
    await tx.serialNumber.updateMany({
      where: { orderId, status: "SOLD" },
      data: { status: "IN_STOCK", orderId: null } as any,
    });
  }

  /**
   * Xả hàng đang giữ về kho. GREATEST(..., 0) kẹp sàn để reservedQuantity
   * không bao giờ âm dù dữ liệu cũ có lệch.
   */
  private async releaseReservation(tx: any, variantId: string, qty: number) {
    await tx.$executeRaw`
      UPDATE "Variant"
      SET "reservedQuantity" = GREATEST(0, "reservedQuantity" - ${Number(qty)}),
          "updatedAt" = NOW()
      WHERE "id" = ${variantId}
    `;
  }

  /** Đính kèm serial của đơn vào response chi tiết (đơn + admin tra bảo hành). */
  private async withOrderSerials(order: any): Promise<OrderResponseDto> {
    const serials = await this.prisma.serialNumber.findMany({
      where: { orderId: order.id },
      select: {
        id: true,
        serial: true,
        variantId: true,
        status: true,
        lot: { select: { id: true, code: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    const allocations = await this.prisma.orderStockAllocation.findMany({
      where: { orderId: order.id },
      include: {
        warehouse: { select: { id: true, name: true, code: true } },
      },
    });
    return { ...this.formatOrderResponse(order), serials, allocations } as any;
  }

  private generateOrderCode(): string {
    // SePay mặc định nhận diện mã thanh toán ORD + 4-20 chữ số; dùng toàn số
    // (timestamp 13 chữ số + 6 chữ số random) để webhook SePay luôn khớp.
    return `ORD${Date.now()}${randomInt(0, 1000000)
      .toString()
      .padStart(6, "0")}`;
  }

  // Create new order
  async createOrder(
    createOrderDto: CreateOrderDto,
    userId?: string,
  ): Promise<OrderResponseDto> {
    const { cartId, shipping, paymentMethod, totals, voucherCode } =
      createOrderDto;
    const shippingQuoteId = createOrderDto.shippingQuoteId;
    if (
      !userId ||
      !createOrderDto.idempotencyKey ||
      createOrderDto.idempotencyKey.length > 80
    )
      throw new HttpException(
        "Cần đăng nhập và khóa checkout hợp lệ",
        HttpStatus.BAD_REQUEST,
      );
    const checkoutKey = `${userId}:${createOrderDto.idempotencyKey}`;
    const priorOrder = await this.prisma.order.findUnique({
      where: { checkoutKey },
    });
    if (priorOrder) return this.getOrderById(priorOrder.id);
    if (userId) {
      const buyer = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { role: true },
      });
      if (buyer && ["SHIPPER", "SUPPLIER"].includes(String(buyer.role))) {
        throw new HttpException(
          {
            success: false,
            message:
              "Tài khoản Shipper/Nhà cung cấp không được phép đặt mua hàng",
          },
          HttpStatus.FORBIDDEN,
        );
      }
    }
    const useWalletRaw = Math.max(
      0,
      Math.round(Number((createOrderDto as any).useWalletAmount || 0)),
    );

    // Get cart with items
    const cart = await this.prisma.cart.findUnique({
      where: { id: cartId },
      include: {
        items: {
          include: {
            variant: {
              include: {
                product: true,
              },
            },
          },
        },
      },
    });

    if (!cart || cart.items.length === 0) {
      throw new HttpException(
        { success: false, message: "Giỏ hàng trống hoặc không tồn tại" },
        HttpStatus.BAD_REQUEST,
      );
    }

    // Không check tồn ở đây nữa: việc giữ hàng làm atomic ngay trong
    // transaction bên dưới để chống oversell khi checkout đồng thời.

    if (!userId || cart.userId !== userId) {
      throw new HttpException(
        {
          success: false,
          message: "Giỏ hàng không thuộc tài khoản đang đăng nhập",
        },
        HttpStatus.FORBIDDEN,
      );
    }
    const existingOrder = await this.prisma.order.findUnique({
      where: { checkoutKey },
    });
    if (existingOrder) return this.getOrderById(existingOrder.id);
    const initialFlashMap = await getActiveFlashSalePrices(
      this.prisma,
      cart.items.map((i) => i.variantId),
    );
    const plan = await this.orderStock.planWarehouses(this.prisma, cart.items);
    let manualQuote: any = null;
    let shipmentQuotes: any[] = [];
    let serverShippingQuote: number;
    if (shippingQuoteId) {
      manualQuote = await this.prisma.manualShippingQuote.findUnique({
        where: { id: shippingQuoteId },
      });
      if (
        !manualQuote ||
        manualQuote.userId !== userId ||
        manualQuote.cartId !== cartId ||
        manualQuote.status !== "APPROVED" ||
        manualQuote.orderId ||
        (manualQuote.expiresAt && manualQuote.expiresAt < new Date()) ||
        manualQuote.quotedFee == null
      ) {
        throw new HttpException(
          "Báo giá vận chuyển thủ công không hợp lệ hoặc đã hết hạn",
          HttpStatus.CONFLICT,
        );
      }
      serverShippingQuote = Number(manualQuote.quotedFee);
    } else {
      try {
        const quoted = await this.shippingService.quoteShipmentPlan(
          plan,
          cart.items,
          {
            toDistrictId: Number(shipping.districtId),
            toWardCode: String(shipping.wardCode || ""),
          },
        );
        serverShippingQuote = quoted.fee;
        shipmentQuotes = quoted.breakdown.shipments;
      } catch (error) {
        if (error instanceof HttpException) throw error;
        throw new HttpException(
          {
            success: false,
            message: "Chưa lấy được cước vận chuyển. Vui lòng thử lại sau.",
          },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
    }

    if (
      totals.shippingFee !== undefined &&
      Number(totals.shippingFee) !== serverShippingQuote
    )
      throw new HttpException(
        "Cước vừa thay đổi. Vui lòng cập nhật báo giá trước khi đặt.",
        HttpStatus.CONFLICT,
      );

    // Create order in transaction with extended timeout (15s instead of default 5s)
    const order = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Cart" WHERE "id" = ${cartId} FOR UPDATE`;
        const prior = await tx.order.findUnique({ where: { checkoutKey } });
        if (prior)
          return tx.order.findUniqueOrThrow({
            where: { id: prior.id },
            include: {
              items: { include: { variant: { include: { product: true } } } },
              payments: true,
            },
          });
        const currentCart = await tx.cart.findUnique({
          where: { id: cartId },
          include: {
            items: { include: { variant: { include: { product: true } } } },
          },
        });
        if (
          !currentCart ||
          currentCart.userId !== userId ||
          !currentCart.items.length ||
          JSON.stringify(
            currentCart.items.map((i) => [i.variantId, i.quantity]).sort(),
          ) !==
            JSON.stringify(
              cart.items.map((i) => [i.variantId, i.quantity]).sort(),
            )
        ) {
          throw new HttpException(
            {
              success: false,
              message: "Giỏ hàng đã thay đổi. Vui lòng tải lại.",
            },
            HttpStatus.CONFLICT,
          );
        }
        // Within transaction, flash quota/price can change; resolved below with lock.
        await this.orderStock.lockVariants(tx, currentCart.items);
        const variantIds = currentCart.items.map((i) => i.variantId);
        const freshVariants = await tx.variant.findMany({
          where: { id: { in: variantIds } },
          include: { product: true },
        });
        const freshFlashMap = await getActiveFlashSalePrices(
          tx,
          variantIds,
          new Date(),
        );
        const pricedLines: Array<{
          item: (typeof cart.items)[number];
          price: number;
          flashSaleItemId: string | null;
          taxRatePercent: number;
        }> = [];
        for (const item of cart.items) {
          const fresh = freshVariants.find((v) => v.id === item.variantId);
          if (!fresh || fresh.product.deletedAt) {
            throw new HttpException(
              {
                success: false,
                message:
                  "Sản phẩm hoặc giá đã thay đổi. Vui lòng kiểm tra lại giỏ.",
              },
              HttpStatus.CONFLICT,
            );
          }
          const initialUnit = getFlashAwareUnitPrice(
            item.variant as any,
            initialFlashMap.get(item.variantId),
          );
          const freshUnit = getFlashAwareUnitPrice(
            fresh,
            freshFlashMap.get(item.variantId),
          );
          if (
            !Number.isInteger(item.quantity) ||
            item.quantity <= 0 ||
            freshUnit.price !== initialUnit.price ||
            freshUnit.flashSaleItemId !== initialUnit.flashSaleItemId
          ) {
            throw new HttpException(
              {
                success: false,
                message:
                  "Sản phẩm hoặc giá đã thay đổi. Vui lòng kiểm tra lại giỏ.",
              },
              HttpStatus.CONFLICT,
            );
          }
          item.variant = fresh;
          const vatFallback = resolveVatPercent(process.env.VAT_RATE);
          const rawTax = fresh.product.taxRate;
          const taxRatePercent =
            rawTax == null || Number.isNaN(Number(rawTax))
              ? vatFallback
              : Math.min(100, Math.max(0, Number(rawTax)));
          pricedLines.push({
            item,
            price: freshUnit.price,
            flashSaleItemId: freshUnit.flashSaleItemId,
            taxRatePercent,
          });
        }
        // Reserve Flash Sale quota atomically before creating the order.
        for (const line of pricedLines) {
          if (!line.flashSaleItemId) continue;
          const claimed = await claimFlashSaleQuota(
            tx,
            line.flashSaleItemId,
            line.item.quantity,
          );
          if (!claimed) {
            throw new HttpException(
              {
                success: false,
                message:
                  "Suất Flash Sale vừa hết. Vui lòng tải lại giỏ hàng để cập nhật giá.",
              },
              HttpStatus.CONFLICT,
            );
          }
        }
        const serverSubtotal = pricedLines.reduce(
          (sum, l) => sum + l.price * Number(l.item.quantity || 0),
          0,
        );
        const serverShipping = serverShippingQuote;
        let itemDiscount = 0;
        let shippingDiscount = 0;
        if (voucherCode) {
          if (!this.voucherService)
            throw new HttpException(
              "Voucher chưa khả dụng",
              HttpStatus.SERVICE_UNAVAILABLE,
            );
          const validated = await this.voucherService.validate(
            voucherCode,
            userId,
            serverSubtotal,
            tx,
          );
          if (validated.voucher.type === "FREESHIP") {
            shippingDiscount = Math.min(validated.discount, serverShipping);
          } else {
            itemDiscount = Math.min(validated.discount, serverSubtotal);
          }
        }
        const priced = priceOrderLines(
          pricedLines.map((l) => ({
            variantId: l.item.variantId,
            quantity: l.item.quantity,
            unitPrice: l.price,
            taxRatePercent: l.taxRatePercent,
          })),
          itemDiscount,
        );
        const totalDiscount = itemDiscount + shippingDiscount;
        const totalRounded = Math.max(
          0,
          priced.subtotal +
            priced.taxTotal +
            serverShipping -
            totalDiscount,
        );
        const effectiveOwner = userId || (cart as any).userId;
        if (voucherCode && !effectiveOwner) {
          throw new HttpException(
            {
              success: false,
              message: "Vui lòng đăng nhập để sử dụng mã khuyến mãi",
            },
            HttpStatus.BAD_REQUEST,
          );
        }
        let useWallet = useWalletRaw;
        if (useWallet > 0) {
          if (!effectiveOwner) {
            throw new HttpException(
              {
                success: false,
                message: "Khách vãng lai không dùng được ví MegaMart",
              },
              HttpStatus.BAD_REQUEST,
            );
          }
          if (!this.walletService) {
            throw new HttpException(
              { success: false, message: "Ví chưa khả dụng, thử lại sau" },
              HttpStatus.BAD_REQUEST,
            );
          }
          useWallet = Math.min(useWallet, totalRounded);
        }
        const remaining = totalRounded - useWallet;
        const paymentCreates: any[] = [];
        if (useWallet > 0) {
          paymentCreates.push({
            provider: "WALLET",
            amount: BigInt(useWallet),
            currency: "VND",
            status: PaymentStatus.PAID,
            settledAmount: BigInt(useWallet),
            settledAt: new Date(),
          });
        }
        if (remaining > 0) {
          paymentCreates.push({
            provider: paymentMethod,
            amount: BigInt(remaining),
            currency: "VND",
            status: PaymentStatus.PENDING,
          });
        }
        if (paymentCreates.length === 0) {
          paymentCreates.push({
            provider: paymentMethod,
            amount: BigInt(totalRounded),
            currency: "VND",
            status: PaymentStatus.PAID,
          });
        }
        const shipmentRows = plan.shipments.map((s, idx) => {
          const quote = shipmentQuotes.find(
            (q) => q.warehouseId === s.warehouseId,
          );
          return {
            warehouseId: s.warehouseId,
            sequence: idx + 1,
            parcel: quote?.parcel ?? null,
            items: s.items,
            fee: quote?.fee ?? 0,
            fromDistrictId: s.warehouse.ghnDistrictId,
            shopId: s.warehouse.ghnShopId,
          };
        });
        const legacySingle =
          shipmentRows.length === 1 && shipmentRows[0].parcel
            ? {
                parcel: shipmentRows[0].parcel,
                warehouseId: shipmentRows[0].warehouseId,
                fromDistrictId: shipmentRows[0].fromDistrictId,
                shopId: shipmentRows[0].shopId,
              }
            : {};
        const newOrder = await tx.order.create({
          data: {
            code: this.generateOrderCode(),
            checkoutKey,
            shippingMetadata: {
              shipments: shipmentRows,
              ...legacySingle,
              ...(manualQuote
                ? {
                    manualQuote: {
                      id: manualQuote.id,
                      fee: serverShippingQuote,
                    },
                  }
                : {}),
            },
            userId: userId || cart.userId,
            status: remaining === 0 ? OrderStatus.PAID : OrderStatus.PENDING,
            total: BigInt(totalRounded),
            discountAmount: BigInt(totalDiscount),
            voucherCode: voucherCode || null,
            vatAmount: BigInt(priced.taxTotal),
            shippingFee: BigInt(serverShipping),
            shippingAddress: shipping as any,
            billingAddress: shipping as any,
            items: {
              create: priced.lines.map((line) => ({
                variantId: line.variantId,
                price: BigInt(Math.round(line.unitPrice)),
                quantity: line.quantity,
                flashSaleItemId:
                  pricedLines.find((p) => p.item.variantId === line.variantId)
                    ?.flashSaleItemId || null,
                taxRate: line.taxRatePercent,
                taxAmount: BigInt(line.taxAmount),
                discountAllocated: BigInt(line.discountAllocated),
              })),
            },
            payments: {
              create: paymentCreates,
            },
            shipments: {
              create: shipmentRows.map((s) => ({
                warehouseId: s.warehouseId,
                sequence: s.sequence,
                parcel: s.parcel ?? undefined,
                items: s.items as any,
                fee: BigInt(Math.round(s.fee || 0)),
                metadata: {
                  fromDistrictId: s.fromDistrictId,
                  shopId: s.shopId,
                } as any,
              })),
            },
          } as any,
          include: {
            items: {
              include: {
                variant: {
                  include: {
                    product: true,
                  },
                },
              },
            },
            payments: true,
          },
        });
        // Trừ ví trong cùng transaction tạo đơn (atomic với giữ hàng)
        if (useWallet > 0 && effectiveOwner) {
          await (this.walletService as any).debit(
            effectiveOwner,
            useWallet,
            newOrder.id,
            "PAYMENT",
            `Thanh toán đơn ${newOrder.code} bằng ví (${useWallet}₫)`,
            tx,
          );
        }

        await this.orderStock.reserveAllocations(
          tx,
          newOrder.id,
          plan.allocations,
        );
        if (manualQuote) {
          const used = await tx.manualShippingQuote.updateMany({
            where: {
              id: manualQuote.id,
              userId,
              cartId,
              status: "APPROVED",
              orderId: null,
              OR: [
                { expiresAt: null },
                { expiresAt: { gt: new Date() } },
              ],
            },
            data: { status: "USED", orderId: newOrder.id },
          });
          if (used.count !== 1) {
            throw new HttpException(
              "Báo giá vận chuyển thủ công đã được dùng hoặc hết hạn",
              HttpStatus.CONFLICT,
            );
          }
        }

        // Clear cart
        await tx.cartItem.deleteMany({
          where: { cartId: cart.id },
        });

        // Nếu đơn có voucher, ghi nhận tiêu thụ thật trong DB
        if (voucherCode && effectiveOwner && this.voucherService) {
          await this.voucherService
            .consume(
              voucherCode,
              effectiveOwner,
              newOrder.id,
              serverSubtotal,
              tx,
            )
            .catch((e) => {
              this.logger.error(
                `Consume voucher ${voucherCode} failed: ${e.message}`,
              );
              // Vẫn cho tạo đơn nếu consume fail? Thường nên fail cả transaction
              throw e;
            });
        }

        return newOrder;
      },
      {
        maxWait: 5000, // Chờ tối đa 5s để lấy connection từ pool
        timeout: 15000, // Cho phép transaction chạy tối đa 15s (thay vì mặc định 5s)
      },
    );

    // Log creation
    const effectiveUserId = userId || cart.userId;
    if (effectiveUserId) {
      await this.auditLogService.log(
        AuditAction.ORDER_CREATE,
        AuditEntity.ORDER,
        effectiveUserId,
        order.id,
        { code: order.code, total: order.total.toString() },
      );
    }

    // Đơn trả đủ bằng ví sinh ra đã PAID ngay: gửi hóa đơn luôn (dedup bên trong).
    if (order.status === OrderStatus.PAID) {
      void this.emailService?.sendInvoice(order.id).catch(() => {});
    }

    return this.formatOrderResponse(order);
  }

  // Get all orders by user
  async getOrdersByUser(userId: string): Promise<OrderResponseDto[]> {
    const orders = await this.prisma.order.findMany({
      where: { userId },
      include: {
        items: {
          include: {
            variant: {
              include: {
                product: {
                  include: {
                    images: true,
                  },
                },
              },
            },
          },
        },
        payments: true,
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        assignedShipper: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            shipperProfile: true,
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    return orders.map((order) => this.formatOrderResponse(order));
  }

  async getOrderInvoice(orderId: string) {
    const order: any = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            variant: {
              include: { product: { select: { id: true, name: true } } },
            },
          },
        },
        payments: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    const paidStatuses = ["PAID", "REFUNDED"];
    const hasPaid = (order.payments || []).some((p: any) =>
      paidStatuses.includes(String(p.status)),
    );
    const allowedOrderStatuses = [
      "PAID",
      "CONFIRMED",
      "PROCESSING",
      "SHIPPING",
      "DELIVERED",
      "COMPLETED",
      "REFUNDED",
    ];
    if (!hasPaid || !allowedOrderStatuses.includes(String(order.status))) {
      throw new HttpException(
        "Đơn chưa thanh toán hoặc không đủ điều kiện xuất hóa đơn",
        HttpStatus.BAD_REQUEST,
      );
    }
    let invoiceNumber = order.invoiceNumber;
    let invoiceIssuedAt = order.invoiceIssuedAt;
    if (!invoiceNumber) {
      invoiceNumber = `INV-${order.code.replace(/^ORD/, "")}`;
      invoiceIssuedAt = new Date();
      await this.prisma.order.update({
        where: { id: order.id },
        data: { invoiceNumber, invoiceIssuedAt },
      });
    }
    const lines = (order.items || []).map((it: any) => {
      const unitPrice = Number(it.price);
      const quantity = Number(it.quantity);
      const lineSubtotal = unitPrice * quantity;
      const discountAllocated = Number(it.discountAllocated || 0);
      return {
        variantId: it.variantId,
        sku: it.variant?.sku || null,
        name: it.variant?.product?.name || it.variant?.sku || it.variantId,
        quantity,
        unitPrice,
        lineSubtotal,
        discountAllocated,
        taxableAmount: lineSubtotal - discountAllocated,
        taxRate: Number(it.taxRate || 0),
        taxAmount: Number(it.taxAmount || 0),
      };
    });
    const subtotal = lines.reduce((s: number, l: any) => s + l.lineSubtotal, 0);
    const discountTotal = lines.reduce(
      (s: number, l: any) => s + l.discountAllocated,
      0,
    );
    const taxTotal = lines.reduce((s: number, l: any) => s + l.taxAmount, 0);
    const paidAmount = (order.payments || [])
      .filter((p: any) => paidStatuses.includes(String(p.status)))
      .reduce((s: number, p: any) => s + Number(p.amount), 0);
    const refundedAmount = (order.payments || []).reduce(
      (s: number, p: any) => s + Number(p.refundedAmount || 0),
      0,
    );
    const address = (order.shippingAddress as any) || {};
    return {
      invoiceNumber,
      issuedAt: invoiceIssuedAt,
      legalNote:
        "Chứng từ bán hàng nội bộ. Tích hợp hóa đơn điện tử với cơ quan thuế cần cấu hình nhà cung cấp bên ngoài.",
      seller: {
        name: process.env.COMPANY_NAME || "MegaMart",
        taxCode: process.env.COMPANY_TAX_CODE || "",
        address: process.env.COMPANY_ADDRESS || "",
        phone: process.env.COMPANY_PHONE || "",
      },
      buyer: {
        name: address.fullName || order.user?.name || "",
        phone: address.phone || "",
        address: address.address || "",
        email: order.user?.email || "",
      },
      orderCode: order.code,
      orderStatus: order.status,
      lines,
      summary: {
        subtotal,
        discountTotal,
        shippingFee: Number(order.shippingFee || 0),
        taxTotal,
        total: Number(order.total),
        paidAmount,
        refundedAmount,
      },
    };
  }

  // Serial lookup + warranty status (buyer sees own sold serial, admin sees all)
  async lookupSerialWarranty(
    serial: string,
    actor: { userId?: string; role?: string },
  ) {
    const code = String(serial || "").trim();
    if (!code) throw new NotFoundException("Thiếu mã serial");
    const row = await this.prisma.serialNumber.findUnique({
      where: { serial: code },
      include: {
        variant: {
          include: {
            product: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    });
    if (!row) throw new NotFoundException("Không tìm thấy serial");
    const order = row.orderId
      ? await this.prisma.order.findUnique({
          where: { id: row.orderId },
          select: { id: true, code: true, userId: true, status: true },
        })
      : null;
    if (actor?.role !== "ADMIN") {
      if (!actor?.userId || !order || order.userId !== actor.userId) {
        throw new ForbiddenException("Không có quyền xem serial này");
      }
    }
    const now = new Date();
    return {
      serial: row.serial,
      status: row.status,
      variantId: row.variantId,
      sku: row.variant.sku,
      product: row.variant.product,
      orderId: order?.id || null,
      orderCode: order?.code || null,
      orderStatus: order?.status || null,
      soldAt: row.soldAt,
      warrantyUntil: row.warrantyUntil,
      warrantyActive: !!row.warrantyUntil && row.warrantyUntil > now,
    };
  }

  // Get order by ID
  async getOrderById(orderId: string): Promise<OrderResponseDto> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            variant: {
              include: {
                product: {
                  include: {
                    images: true,
                  },
                },
              },
            },
          },
        },
        payments: true,
        shipments: {
          include: { warehouse: { select: { id: true, name: true, code: true } } },
          orderBy: { sequence: "asc" },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        assignedShipper: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            shipperProfile: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException("Không tìm thấy đơn hàng");
    }

    return this.withOrderSerials(order);
  }

  // Get order by code
  async getOrderByCode(code: string): Promise<OrderResponseDto> {
    const order = await this.prisma.order.findUnique({
      where: { code },
      include: {
        items: {
          include: {
            variant: {
              include: {
                product: {
                  include: {
                    images: true,
                  },
                },
              },
            },
          },
        },
        payments: true,
        shipments: {
          include: { warehouse: { select: { id: true, name: true, code: true } } },
          orderBy: { sequence: "asc" },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        assignedShipper: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            shipperProfile: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException("Không tìm thấy đơn hàng");
    }

    return this.withOrderSerials(order);
  }

  // Update order status
  async updateOrderStatus(
    orderId: string,
    updateOrderDto: UpdateOrderDto,
    userId?: string,
    opts: { skipPaymentCheck?: boolean } = {},
  ): Promise<OrderResponseDto> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: true,
        payments: true,
      },
    });

    if (!order) {
      throw new NotFoundException("Không tìm thấy đơn hàng");
    }

    const newStatus = updateOrderDto.status;

    if (!newStatus) {
      throw new HttpException(
        { success: false, message: "Trạng thái mới là bắt buộc" },
        HttpStatus.BAD_REQUEST,
      );
    }

    if (newStatus === OrderStatus.REFUNDED)
      throw new HttpException(
        "Vui lòng dùng quy trình hoàn tiền đã duyệt.",
        HttpStatus.BAD_REQUEST,
      );
    if (
      newStatus === OrderStatus.CANCELED &&
      (PRE_FULFILLMENT_STATUSES as readonly OrderStatus[]).includes(
        order.status,
      )
    )
      return this.cancelOrder(orderId);

    // Check payment status for non-COD orders (mix-payment)
    const hasPendingOnlinePayment = (order.payments || []).some(
      (p) =>
        !["COD", "OTHER", "WALLET"].includes(String(p.provider)) &&
        p.status !== PaymentStatus.PAID &&
        p.status !== PaymentStatus.REFUNDED,
    );

    // Allow update if:
    // 1. Cancelling or Failing order
    // 2. Marking as PAID (confirming payment manually)
    const isAllowedUpdate =
      newStatus === OrderStatus.CANCELED ||
      newStatus === OrderStatus.FAILED ||
      newStatus === OrderStatus.PAID;

    if (!isAllowedUpdate && !opts.skipPaymentCheck && hasPendingOnlinePayment) {
      throw new HttpException(
        {
          success: false,
          message:
            "Đơn hàng chưa hoàn tất thanh toán online. Vui lòng cập nhật trạng thái đã thanh toán (PAID) trước khi xử lý.",
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    const currentStatus = order.status;

    // Validate state transition
    validateTransition(currentStatus, newStatus);

    // Use transaction to update order and create history
    let codCollected = false;
    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.order.updateMany({
        where: { id: orderId, status: currentStatus },
        data: { status: newStatus },
      });
      if (claim.count !== 1)
        throw new HttpException(
          {
            success: false,
            message: "Đơn vừa đổi trạng thái. Vui lòng tải lại.",
          },
          HttpStatus.CONFLICT,
        );
      // Update order status
      const updated = await tx.order.update({
        where: { id: orderId },
        data: {
          status: newStatus,
        },
        include: {
          items: {
            include: {
              variant: {
                include: {
                  product: true,
                },
              },
            },
          },
          payments: true,
        },
      });

      // Manual receipt needs an audit reference and must be recorded per payment.
      if (newStatus === OrderStatus.PAID) {
        if (!updateOrderDto.reason?.trim() && !updateOrderDto.note?.trim())
          throw new HttpException(
            "Cần ghi chú chứng từ thu tiền khi xác nhận thủ công",
            HttpStatus.BAD_REQUEST,
          );
        for (const p of order.payments.filter((p) =>
          ["PENDING", "FAILED"].includes(p.status),
        )) {
          await tx.payment.update({
            where: { id: p.id },
            data: {
              status: "PAID",
              settledAmount: p.amount,
              settledAt: new Date(),
              settlementReference: updateOrderDto.note || updateOrderDto.reason,
            },
          });
        }
        // Refresh payment info in returned object
        if (updated.payments) {
          updated.payments.forEach((p) => (p.status = PaymentStatus.PAID));
        }
      }

      // Đơn vừa giao xong: COD thu tiền mặt được đánh PAID ngay trong
      // transaction — dù shipper chụp POD, GHN báo delivered hay admin bấm tay.
      if (newStatus === OrderStatus.DELIVERED) {
        const marked = await tx.payment.updateMany({
          where: {
            orderId: orderId,
            status: PaymentStatus.PENDING,
            provider: { in: ["COD", "OTHER"] as any },
          },
          data: { status: PaymentStatus.PAID },
        });
        codCollected = marked.count > 0;
        if (codCollected && updated.payments) {
          updated.payments.forEach((p) => {
            if (
              String(p.status) !== "PAID" &&
              ["COD", "OTHER"].includes(String(p.provider))
            ) {
              p.status = PaymentStatus.PAID;
            }
          });
        }
      }

      // Create status history
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: currentStatus,
          toStatus: newStatus,
          changedBy: updateOrderDto.changedBy || null,
          reason: updateOrderDto.reason || null,
          note: updateOrderDto.note || null,
        },
      });

      // Khi đơn bắt đầu vào luồng xử lý/giao hàng, tự gán shipper active ít đơn nhất.
      if (
        newStatus === OrderStatus.PROCESSING ||
        newStatus === OrderStatus.SHIPPING
      ) {
        const assignedId = await this.assignRandomShipperIfNeeded(
          orderId,
          tx,
          userId || updateOrderDto.changedBy || "SYSTEM",
        );
        if (assignedId) (updated as any).assignedShipperId = assignedId;
      }

      // Sắp xếp theo variantId để tránh deadlock giữa các transaction.
      const sortedItems = [...order.items].sort((a: any, b: any) =>
        String(a.variantId).localeCompare(String(b.variantId)),
      );
      if (newStatus === OrderStatus.SHIPPING) {
        await this.orderStock.ship(tx, order);
        await tx.order.update({
          where: { id: orderId },
          data: { shippingStatus: "delivering" },
        });
        // Đồng bộ từng kiện để admin/khách thấy đúng trạng thái vận chuyển
        // (trước đây kiện vẫn kẹt ở ready_to_pick dù đơn đã SHIPPING).
        await tx.orderShipment.updateMany({
          where: {
            orderId,
            shippingStatus: {
              notIn: ["CANCELLED", "cancel", "cancelled", "delivered"],
            },
          },
          data: { shippingStatus: "delivering" },
        });
        (updated as any).shippingStatus = "delivering";
      } else if (shouldReleaseReservation(currentStatus, newStatus)) {
        await this.orderStock.release(tx, orderId, order.items);
        await this.releaseOrderSerials(tx, orderId);
        await releaseFlashSaleQuota(tx, order.items);
      }
      // Financial refunds and lost/damaged shipments never restore physical inventory.

      // Đơn hủy/thất bại/hoàn tiền: hoàn voucher đã dùng (nếu có) để khách
      // đặt lại được. release() idempotent nên gọi lại cũng an toàn.
      if (
        newStatus === OrderStatus.CANCELED ||
        newStatus === OrderStatus.FAILED
      ) {
        await this.voucherService?.release(orderId, tx);
        await this.loyaltyService?.revokeOrderPoints(orderId, tx);
      }

      // Đơn giao thành công: đồng bộ shippingStatus để badge/timeline hiện
      // "Giao thành công" — đường POD nội bộ không có webhook GHN delivered.
      if (newStatus === OrderStatus.DELIVERED) {
        await tx.order.update({
          where: { id: orderId },
          data: { shippingStatus: "delivered" },
        });
        // Mọi kiện chưa hủy đều đã giao xong khi đơn chuyển DELIVERED
        // (kể cả đường admin xác nhận tay, không qua webhook GHN).
        await tx.orderShipment.updateMany({
          where: {
            orderId,
            shippingStatus: { notIn: ["CANCELLED", "cancel", "cancelled"] },
          },
          data: { shippingStatus: "delivered" },
        });
        (updated as any).shippingStatus = "delivered";
      }

      // Khi đơn hoàn tất / giao thành công, cộng điểm loyalty
      if (
        [OrderStatus.DELIVERED, OrderStatus.COMPLETED].includes(
          newStatus as any,
        )
      ) {
        await this.loyaltyService?.awardOrderPoints(orderId, tx);
      }

      // Exchange hai chiều: đơn thay thế đi qua SHIPPING/DELIVERED/COMPLETED
      // thì cập nhật luôn ExchangeRequest liên kết để khép vòng quy trình đổi hàng.
      const replacementExchange = await (tx as any).exchangeRequest.findFirst({
        where: { replacementOrderId: orderId },
      });
      if (
        replacementExchange &&
        !["COMPLETED", "CANCELED", "REJECTED"].includes(
          replacementExchange.status,
        )
      ) {
        const nextExchangeStatus =
          newStatus === OrderStatus.SHIPPING
            ? "SHIPPED"
            : newStatus === OrderStatus.DELIVERED ||
                newStatus === OrderStatus.COMPLETED
              ? "COMPLETED"
              : newStatus === OrderStatus.CANCELED ||
                  newStatus === OrderStatus.FAILED
                ? "CANCELED"
                : null;
        if (
          nextExchangeStatus &&
          nextExchangeStatus !== replacementExchange.status
        ) {
          await (tx as any).exchangeRequest.update({
            where: { id: replacementExchange.id },
            data: {
              status: nextExchangeStatus,
              ...(nextExchangeStatus === "COMPLETED"
                ? { completedAt: new Date() }
                : {}),
            },
          });
          await (tx as any).exchangeEvent.create({
            data: {
              exchangeId: replacementExchange.id,
              action: "REPLACEMENT_ORDER_STATUS",
              fromStatus: replacementExchange.status,
              toStatus: nextExchangeStatus,
              note: `Đơn thay thế ${order.code} → ${newStatus}`,
              createdBy: userId || "SYSTEM",
            },
          });
        }
      }

      return updated;
    });

    // Ghi event vận chuyển tổng hợp sau commit để timeline phản ánh ngay khi
    // chuyển trạng thái, không phải chờ GHN webhook (GHN ngoài thực tế có thể
    // vẫn ở ready_to_pick hoặc bắn retry muộn làm timeline tụt lùi). Viết
    // best-effort ngoài transaction để lỗi ghi timeline không bao giờ poison/
    // kéo sập transaction đổi trạng thái (lỗi 25P02 của Postgres).
    const syntheticEvent =
      newStatus === OrderStatus.SHIPPING
        ? {
            status: "delivering",
            message:
              updateOrderDto.reason ||
              updateOrderDto.note ||
              "Đang giao hàng (bàn giao vận chuyển)",
            action: "STATUS_TO_SHIPPING",
          }
        : newStatus === OrderStatus.DELIVERED
          ? {
              status: "delivered",
              message:
                updateOrderDto.reason ||
                updateOrderDto.note ||
                "Giao hàng thành công",
              action: "STATUS_TO_DELIVERED",
            }
          : null;
    if (syntheticEvent) {
      try {
        const dup = await (this.prisma as any).shipmentEvent.findFirst({
          where: { orderId, status: syntheticEvent.status },
          select: { id: true },
        });
        if (!dup) {
          await (this.prisma as any).shipmentEvent.create({
            data: {
              orderId,
              ghnCode: (updatedOrder as any).shippingOrderCode ?? null,
              status: syntheticEvent.status,
              kind: "TRACKING",
              message: syntheticEvent.message,
              occurredAt: new Date(),
              raw: { synthetic: true, action: syntheticEvent.action },
              createdBy: userId || updateOrderDto.changedBy || "SYSTEM",
            },
          });
        }
      } catch (e) {
        this.logger?.warn?.(
          `Synthetic ${syntheticEvent.status} event skipped (${order.code}): ${(e as Error).message}`,
        );
      }
    }

    let ghnJustCreated = false;
    if (
      newStatus === OrderStatus.CONFIRMED &&
      !(order as any).shippingOrderCode
    ) {
      try {
        // Tự tạo vận đơn GHN. Nếu thất bại (do thiếu địa chỉ GHN), vẫn cho phép
        // lên CONFIRMED để admin bổ sung địa chỉ và bấm tạo lại sau.
        await this.createGhnShipment(
          orderId,
          { note: updateOrderDto.note },
          userId || updateOrderDto.changedBy,
        );
        ghnJustCreated = true;
      } catch (e) {
        this.logger.warn(
          `Tự tạo vận đơn GHN cho đơn ${order.code} thất bại (admin có thể tạo lại thủ công): ${(e as Error).message}`,
        );
      }
    }
    // createGhnShipment đã ghi mã GHN xuống DB: đọc lại để response trả về
    // có mã vận đơn ngay, admin khỏi phải F5.
    let responseOrder: any = updatedOrder;
    if (ghnJustCreated) {
      const refreshed = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: {
          shippingOrderCode: true,
          shippingStatus: true,
          expectedDeliveryDate: true,
        },
      });
      if (refreshed) {
        responseOrder = { ...updatedOrder, ...refreshed };
      }
    }

    // Log status change
    if (userId) {
      await this.auditLogService.log(
        AuditAction.ORDER_STATUS_CHANGE,
        AuditEntity.ORDER,
        userId,
        orderId,
        { from: currentStatus, to: newStatus, note: updateOrderDto.note },
      );
    }

    // Ghi nhận thu COD để kế toán đối soát ai/khi nào thu tiền.
    if (codCollected) {
      await this.prisma.orderStatusHistory
        .create({
          data: {
            orderId,
            fromStatus: OrderStatus.DELIVERED,
            toStatus: OrderStatus.DELIVERED,
            changedBy: userId || (updateOrderDto as any).changedBy || "SYSTEM",
            reason: "Thu COD thành công khi giao hàng",
          },
        })
        .catch((e: any) =>
          this.logger?.warn?.(`Không ghi được lịch sử thu COD: ${e?.message}`),
        );
    }

    // Gửi hóa đơn/biên lai nền khi đơn vừa được thanh toán hoặc vừa giao
    // xong (COD thu tiền). Dedup nằm trong EmailService nên gọi lại an toàn.
    if (newStatus === OrderStatus.PAID) {
      void this.emailService?.sendInvoice(orderId).catch(() => {});
    } else if (newStatus === OrderStatus.DELIVERED) {
      void this.emailService
        ?.sendInvoice(orderId, { receipt: true })
        .catch(() => {});
    } else if (newStatus === OrderStatus.SHIPPING) {
      void this.emailService
        ?.sendShipmentUpdate(orderId, "shipped")
        .catch(() => {});
    }

    // Đơn thất bại/hủy/hoàn tiền cũng phải có dòng trên timeline vận chuyển.
    if (
      newStatus === OrderStatus.FAILED ||
      newStatus === OrderStatus.CANCELED
    ) {
      const label =
        newStatus === OrderStatus.FAILED
          ? "Giao hàng thất bại"
          : "Đơn hàng đã hủy";
      await (this.prisma as any).shipmentEvent
        .create({
          data: {
            orderId,
            ghnCode: (responseOrder as any)?.shippingOrderCode ?? null,
            status: String(newStatus).toLowerCase(),
            kind: "TRACKING",
            message: updateOrderDto.reason
              ? `${label}: ${updateOrderDto.reason}`
              : label,
            createdBy: userId || (updateOrderDto as any).changedBy || null,
          },
        })
        .catch((e: any) =>
          this.logger?.warn?.(
            `Không ghi được event ${newStatus}: ${e?.message}`,
          ),
        );
    }

    return this.formatOrderResponse(responseOrder);
  }

  /**
   * Tạo đơn vận chuyển GHN cho đơn hàng (admin bấm tay, đơn CONFIRMED/PROCESSING).
   */
  async createGhnShipment(
    orderId: string,
    opts: {
      weight?: number;
      note?: string;
      requiredNote?: string;
      provinceId?: number;
      districtId?: number;
      wardCode?: string;
    } = {},
    adminId?: string,
  ): Promise<OrderResponseDto> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: { include: { variant: { include: { product: true } } } },
        payments: true,
        shipments: {
          include: { warehouse: true },
          orderBy: { sequence: "asc" },
        },
      },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    if (
      order.status !== OrderStatus.CONFIRMED &&
      order.status !== OrderStatus.PROCESSING
    ) {
      throw new HttpException(
        {
          success: false,
          message: "Chỉ tạo đơn GHN cho đơn hàng đã xác nhận/đang xử lý",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const shippingAddress = {
      ...((order.shippingAddress as any) || {}),
      ...(opts.provinceId != null
        ? { provinceId: Number(opts.provinceId) }
        : {}),
      ...(opts.districtId != null
        ? { districtId: Number(opts.districtId) }
        : {}),
      ...(opts.wardCode != null ? { wardCode: String(opts.wardCode) } : {}),
    };

    // New orders carry one OrderShipment per warehouse parcel.
    if (order.shipments.length > 0) {
      if ((order.shippingMetadata as any)?.manualQuote) {
        throw new HttpException(
          "Đơn có báo giá vận chuyển thủ công (hàng nặng/cồng kềnh). Vui lòng xử lý vận chuyển ngoài hệ thống GHN tự động.",
          HttpStatus.BAD_REQUEST,
        );
      }
      if (order.shipments.every((s) => s.shippingOrderCode)) {
        throw new HttpException(
          "Đơn đã có đủ vận đơn GHN cho tất cả kiện",
          HttpStatus.BAD_REQUEST,
        );
      }
      const codTotal = (order.payments || [])
        .filter(
          (p: any) =>
            ["COD", "OTHER"].includes(String(p.provider)) &&
            String(p.status) !== "PAID",
        )
        .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
      const orderSubtotal = order.items.reduce(
        (s: number, i: any) => s + Number(i.price) * i.quantity,
        0,
      );
      let remainingCod = codTotal;
      const codShares = new Map<string, number>();
      order.shipments.forEach((s, idx) => {
        const sItems = Array.isArray(s.items) ? (s.items as any[]) : [];
        const sub = sItems.reduce((sum: number, si: any) => {
          const oi = order.items.find((i: any) => i.variantId === si.variantId);
          return sum + (oi ? Number(oi.price) * Number(si.quantity) : 0);
        }, 0);
        if (idx === order.shipments.length - 1) {
          codShares.set(s.id, Math.max(0, remainingCod));
          remainingCod = 0;
        } else {
          const share =
            orderSubtotal > 0
              ? Math.floor((codTotal * sub) / orderSubtotal)
              : 0;
          codShares.set(s.id, Math.min(remainingCod, share));
          remainingCod -= Math.min(remainingCod, share);
        }
      });

      const createdCodes: string[] = [];
      for (const shipment of order.shipments) {
        if (shipment.shippingOrderCode) continue;
        const parcel = shipment.parcel as any;
        const meta: any = shipment.metadata || {};
        if (!parcel || !meta.fromDistrictId || !meta.shopId) {
          throw new HttpException(
            `Kiện #${shipment.sequence} thiếu thông tin kiện/kho xuất hoặc kho chưa cấu hình GHN`,
            HttpStatus.BAD_REQUEST,
          );
        }
        const sItems = Array.isArray(shipment.items)
          ? (shipment.items as any[])
          : [];
        const ghnItems = sItems
          .map((si: any) => {
            const oi = order.items.find(
              (i: any) => i.variantId === si.variantId,
            );
            if (!oi) return null;
            return {
              quantity: Number(si.quantity),
              price: oi.price,
              variant: oi.variant
                ? { product: { name: oi.variant.product?.name } }
                : null,
            };
          })
          .filter(Boolean) as any[];
        const shipSubtotal = sItems.reduce((sum: number, si: any) => {
          const oi = order.items.find((i: any) => i.variantId === si.variantId);
          return sum + (oi ? Number(oi.price) * Number(si.quantity) : 0);
        }, 0);
        const clientCode =
          order.shipments.length === 1
            ? order.code
            : `${order.code.slice(0, 44)}-P${shipment.sequence}`;
        const created = await this.shippingService.createGhnOrder(
          {
            id: order.id,
            code: order.code,
            clientCode,
            codAmountOverride: codShares.get(shipment.id) || 0,
            total: shipSubtotal > 0 ? shipSubtotal : order.total,
            parcel,
            fromDistrictId: Number(meta.fromDistrictId),
            shopId: Number(meta.shopId),
            shippingAddress,
            payments: order.payments.map((p: any) => ({
              provider: String(p.provider),
              status: String(p.status),
              amount: p.amount,
            })),
            items: ghnItems,
          },
          opts,
        );
        try {
          await this.prisma.orderShipment.update({
            where: { id: shipment.id },
            data: {
              shippingOrderCode: created.orderCode,
              fee: BigInt(Math.round(created.fee)),
              codAmount: BigInt(codShares.get(shipment.id) || 0),
              shippingStatus: "ready_to_pick",
              expectedDeliveryDate: created.expectedDelivery
                ? new Date(created.expectedDelivery)
                : null,
              metadata: { ...meta, created: created.metadata },
            },
          });
        } catch (error) {
          await this.shippingService
            .cancelGhnOrder([created.orderCode])
            .catch(() => {});
          throw error;
        }
        createdCodes.push(created.orderCode);
      }
      const updatedShipments = await this.prisma.orderShipment.findMany({
        where: { orderId },
        orderBy: { sequence: "asc" },
      });
      const totalRealFee = updatedShipments.reduce(
        (s, x) => s + x.fee,
        0n,
      );
      await this.prisma.order.update({
        where: { id: orderId },
        data: {
          shippingCarrier: "GHN",
          shippingAddress,
          shippingOrderCode:
            updatedShipments.length === 1
              ? updatedShipments[0].shippingOrderCode
              : null,
          shippingFeeReal: totalRealFee,
          shippingStatus: "ready_to_pick",
          shippingMetadata: {
            ...(typeof order.shippingMetadata === "object" &&
            order.shippingMetadata !== null
              ? (order.shippingMetadata as any)
              : {}),
            shipmentCodes: updatedShipments
              .map((x) => x.shippingOrderCode)
              .filter(Boolean),
            ...(updatedShipments.length === 1
              ? { created: (updatedShipments[0].metadata as any)?.created }
              : {}),
          } as any,
        },
      });
      await this.prisma.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: order.status,
          toStatus: order.status,
          changedBy: adminId || null,
          reason: `Tạo ${createdCodes.length} vận đơn GHN: ${createdCodes.join(", ")}`,
        },
      });
      return this.getOrderByCode(order.code);
    }

    // Legacy order (created before multi-shipment): keep old single-waybill path.
    if (order.shippingOrderCode) {
      throw new HttpException(
        {
          success: false,
          message: `Đơn đã có vận đơn GHN ${order.shippingOrderCode}`,
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const created = await this.shippingService.createGhnOrder(
      {
        id: order.id,
        code: order.code,
        total: order.total,
        parcel: (order.shippingMetadata as any)?.parcel,
        fromDistrictId: (order.shippingMetadata as any)?.fromDistrictId,
        shopId: (order.shippingMetadata as any)?.shopId,
        shippingAddress,
        payments: order.payments.map((p) => ({
          provider: String(p.provider),
          status: String(p.status),
          amount: p.amount,
        })),
        items: order.items.map((i) => ({
          quantity: i.quantity,
          price: i.price,
          variant: i.variant
            ? { product: { name: i.variant.product?.name } }
            : null,
        })),
      },
      opts,
    );
    try {
      await this.prisma.order.update({
        where: { id: orderId },
        data: {
          shippingCarrier: "GHN",
          shippingAddress: shippingAddress,
          shippingOrderCode: created.orderCode,
          shippingFeeReal: BigInt(Math.round(created.fee)),
          shippingStatus: "ready_to_pick",
          expectedDeliveryDate: created.expectedDelivery
            ? new Date(created.expectedDelivery)
            : null,
          shippingMetadata: {
            ...(typeof order.shippingMetadata === "object" &&
            order.shippingMetadata !== null
              ? (order.shippingMetadata as any)
              : {}),
            created: created.metadata,
          } as any,
        },
      });
    } catch (error) {
      await this.shippingService
        .cancelGhnOrder([created.orderCode])
        .catch(() => {});
      throw error;
    }
    await this.prisma.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: order.status,
        toStatus: order.status,
        changedBy: adminId || null,
        reason: `Tạo đơn GHN ${created.orderCode}`,
      },
    });
    return this.getOrderByCode(order.code);
  }

  /**
   * Hủy đơn vận chuyển trên GHN (dọn cước staging). Giữ lại mã để đối chiếu.
   */
  async cancelGhnShipment(
    orderId: string,
    adminId?: string,
  ): Promise<OrderResponseDto> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { shipments: { orderBy: { sequence: "asc" } } },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    if (order.shipments.length > 0) {
      const codes = order.shipments
        .filter((s) => s.shippingOrderCode)
        .map((s) => s.shippingOrderCode!) as string[];
      if (!codes.length) {
        throw new HttpException(
          { success: false, message: "Đơn chưa có vận đơn GHN" },
          HttpStatus.BAD_REQUEST,
        );
      }
      await this.shippingService.cancelGhnOrder(codes);
      await this.prisma.$transaction(async (tx) => {
        for (const s of order.shipments) {
          if (!s.shippingOrderCode) continue;
          const meta: any = s.metadata || {};
          await tx.orderShipment.update({
            where: { id: s.id },
            data: {
              shippingOrderCode: null,
              shippingStatus: "CANCELLED",
              metadata: {
                ...meta,
                cancelledCodes: [
                  ...(Array.isArray(meta.cancelledCodes)
                    ? meta.cancelledCodes
                    : []),
                  s.shippingOrderCode,
                ],
              },
            },
          });
        }
        await tx.order.update({
          where: { id: orderId },
          data: {
            shippingOrderCode: null,
            shippingStatus: "cancel",
            shippingMetadata: {
              ...(typeof order.shippingMetadata === "object" &&
              order.shippingMetadata !== null
                ? (order.shippingMetadata as any)
                : {}),
              cancelledCodes: codes,
            } as any,
          },
        });
        await tx.orderStatusHistory.create({
          data: {
            orderId,
            fromStatus: order.status,
            toStatus: order.status,
            changedBy: adminId || null,
            reason: `Hủy ${codes.length} vận đơn GHN: ${codes.join(", ")}`,
          },
        });
      });
      return this.getOrderByCode(order.code);
    }
    if (!order.shippingOrderCode) {
      throw new HttpException(
        { success: false, message: "Đơn chưa có vận đơn GHN" },
        HttpStatus.BAD_REQUEST,
      );
    }
    const cancelledCode = order.shippingOrderCode;
    await this.shippingService.cancelGhnOrder([cancelledCode]);
    // Xóa mã để tạo lại vận đơn mới được; mã cũ lưu trong metadata đối chiếu.
    await this.prisma.order.update({
      where: { id: orderId },
      data: {
        shippingOrderCode: null,
        shippingStatus: "cancel",
        shippingMetadata: {
          ...(typeof order.shippingMetadata === "object" &&
          order.shippingMetadata !== null
            ? (order.shippingMetadata as any)
            : {}),
          cancelledCodes: [
            ...(((order.shippingMetadata as any)?.cancelledCodes as string[]) ||
              []),
            cancelledCode,
          ],
        },
      },
    });
    await this.prisma.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: order.status,
        toStatus: order.status,
        changedBy: adminId || null,
        reason: `Hủy đơn GHN ${order.shippingOrderCode}`,
      },
    });
    return this.getOrderByCode(order.code);
  }

  /**
   * Lấy link in vận đơn GHN và đánh dấu đã in trong metadata.
   */
  async printGhnShipment(orderId: string, adminId?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { shipments: { orderBy: { sequence: "asc" } } },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    if (order.shipments.length > 0) {
      const active = order.shipments.filter((s) => s.shippingOrderCode);
      if (!active.length) {
        throw new HttpException(
          { success: false, message: "Đơn chưa có mã vận đơn GHN để in" },
          HttpStatus.BAD_REQUEST,
        );
      }
      const prints: any[] = [];
      for (const s of active) {
        const print = await this.shippingService.printGhnOrder(
          s.shippingOrderCode!,
        );
        await this.prisma.orderShipment.update({
          where: { id: s.id },
          data: {
            metadata: {
              ...((s.metadata as any) || {}),
              printed: true,
              printedAt: new Date().toISOString(),
              lastPrintToken: print.token,
            },
          },
        });
        prints.push({
          ...print,
          shipmentId: s.id,
          shippingOrderCode: s.shippingOrderCode,
        });
      }
      await this.prisma.order.update({
        where: { id: orderId },
        data: {
          shippingMetadata: {
            ...(typeof order.shippingMetadata === "object" &&
            order.shippingMetadata !== null
              ? (order.shippingMetadata as any)
              : {}),
            printed: true,
            printedAt: new Date().toISOString(),
            lastPrintToken: prints[0]?.token || null,
          } as any,
        },
      });
      await this.prisma.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: order.status,
          toStatus: order.status,
          changedBy: adminId || null,
          reason: `In ${prints.length} vận đơn GHN`,
        },
      });
      return {
        token: prints[0].token,
        printUrl: prints[0].printUrl,
        shipments: prints,
      };
    }
    if (!order.shippingOrderCode) {
      throw new HttpException(
        { success: false, message: "Đơn chưa có mã vận đơn GHN để in" },
        HttpStatus.BAD_REQUEST,
      );
    }

    const print = await this.shippingService.printGhnOrder(
      order.shippingOrderCode,
    );
    await this.prisma.order.update({
      where: { id: orderId },
      data: {
        shippingMetadata: {
          ...(typeof order.shippingMetadata === "object" &&
          order.shippingMetadata !== null
            ? (order.shippingMetadata as any)
            : {}),
          printed: true,
          printedAt: new Date().toISOString(),
          lastPrintToken: print.token,
        },
      },
    });
    await this.prisma.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: order.status,
        toStatus: order.status,
        changedBy: adminId || null,
        reason: `In vận đơn GHN ${order.shippingOrderCode}`,
      },
    });
    return print;
  }

  /**
   * Admin bàn giao cho shipper -> đơn chuyển sang đang giao hàng.
   * - Có vận đơn GHN: yêu cầu đã in vận đơn (giữ nguyên luồng cũ).
   * - Giao nội bộ bằng shipper nhà (không có mã GHN): cho bàn giao thẳng.
   */
  async handoverToShipper(
    orderId: string,
    shipperId?: string,
    adminId?: string,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        payments: true,
        shipments: { orderBy: { sequence: "asc" } },
      },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    // P0.2: Chặn bàn giao đơn online chưa trả tiền. COD/OTHER/WALLET-PAID
    // vẫn qua được (updateOrderStatus đã loại trừ nhóm này khỏi pending check).
    const hasPendingOnline = (order.payments || []).some(
      (p: any) =>
        !["COD", "OTHER", "WALLET"].includes(String(p.provider)) &&
        p.status === PaymentStatus.PENDING,
    );
    if (hasPendingOnline) {
      throw new HttpException(
        {
          success: false,
          message:
            "Đơn online chưa thanh toán. Vui lòng xác nhận đã nhận tiền (đánh PAID) trước khi bàn giao shipper.",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const useGhn =
      !!order.shippingOrderCode ||
      (order.shipments || []).some((s: any) => !!s.shippingOrderCode);
    if (useGhn) {
      const metadata =
        typeof order.shippingMetadata === "object" &&
        order.shippingMetadata !== null
          ? (order.shippingMetadata as any)
          : {};
      const shipmentList = order.shipments || [];
      const allPrinted =
        shipmentList.length > 0
          ? shipmentList.every(
              (s: any) =>
                !!s.shippingOrderCode && !!(s.metadata as any)?.printed,
            )
          : !!metadata.printed;
      if (!allPrinted) {
        throw new HttpException(
          {
            success: false,
            message:
              shipmentList.length > 1
                ? "Vui lòng in vận đơn GHN cho tất cả kiện trước khi bàn giao shipper"
                : "Vui lòng in vận đơn GHN trước khi bàn giao shipper",
          },
          HttpStatus.BAD_REQUEST,
        );
      }
    }
    let assigned: any = null;
    let assignmentMessage = "";
    const describeShipper = (u: any) => {
      const p = u?.shipperProfile;
      return `${u?.name || u?.email || "Shipper"}${p?.phone ? ` · ${p.phone}` : ""}${p?.vehiclePlate ? ` · ${p.vehiclePlate}` : ""}`;
    };
    if (shipperId) {
      // Admin chỉ định shipper cụ thể: phải là SHIPPER có hồ sơ đang hoạt động.
      assigned = await this.shippersService!.getActiveShipperById(shipperId);
      if (order.assignedShipperId !== shipperId) {
        await this.prisma.order.update({
          where: { id: orderId },
          data: { assignedShipperId: shipperId } as any,
        });
        assignmentMessage = `Admin chỉ định shipper ${describeShipper(assigned)}`;
      }
    } else if (order.assignedShipperId) {
      // Đơn đã có shipper phụ trách: xác nhận shipper vẫn đang hoạt động.
      assigned = await this.shippersService!.getActiveShipperById(
        order.assignedShipperId,
      );
    } else {
      // Chưa phân công: tự chọn shipper active ít đơn nhất.
      assigned = await this.shippersService!.getLeastBusyActiveShipper(
        this.prisma,
      );
      if (!assigned) {
        throw new HttpException(
          {
            success: false,
            message:
              "Chưa có shipper đang hoạt động để bàn giao. Vui lòng tạo/kích hoạt shipper trong mục Shipper giao hàng.",
          },
          HttpStatus.BAD_REQUEST,
        );
      }
      await this.prisma.order.update({
        where: { id: orderId },
        data: { assignedShipperId: assigned.id } as any,
      });
      assignmentMessage = `Hệ thống tự phân công shipper ${describeShipper(assigned)}`;
    }
    if (assignmentMessage) {
      await this.prisma.orderStatusHistory
        .create({
          data: {
            orderId,
            fromStatus: order.status,
            toStatus: order.status,
            changedBy: adminId || null,
            reason: assignmentMessage,
          },
        })
        .catch(() => {});
      await (this.prisma as any).shipmentEvent
        .create({
          data: {
            orderId,
            status: "assign_shipper",
            kind: "TRACKING",
            message: assignmentMessage,
            createdBy: adminId || null,
          },
        })
        .catch((e: any) =>
          this.logger?.warn?.(
            `Không ghi được event chỉ định shipper: ${e?.message}`,
          ),
        );
    }
    const shipperLabel = `${assigned?.name || assigned?.email || "shipper"}${assigned?.shipperProfile?.phone ? ` (${assigned.shipperProfile.phone})` : ""}`;
    return this.updateOrderStatus(
      orderId,
      {
        status: OrderStatus.SHIPPING,
        reason: useGhn
          ? `Đã in vận đơn và bàn giao cho shipper ${shipperLabel}`
          : `Bàn giao shipper ${shipperLabel} (giao nội bộ, không qua GHN)`,
      } as any,
      adminId,
    );
  }

  /**
   * Đồng bộ trạng thái từ webhook GHN (có idempotency qua ShipmentEvent).
   * - transporting/sorting/delivering/... -> tiến tới SHIPPING
   * - delivered -> DELIVERED (+ mark COD PAID)
   * - delivery_fail -> giữ SHIPPING, ghi INCIDENT để chờ giao lại
   * - lost/damage -> ghi INCIDENT + chuyển SHIPPING->FAILED (hoàn kho)
   * - return nhóm -> ghi event, không tự REFUNDED (admin duyệt hoàn tiền)
   * Không bao giờ tự hủy đơn.
   */
  async applyGhnWebhookStatus(payload: {
    clientCode?: string;
    ghnCode?: string;
    status: string;
    expectedDelivery?: string | number | null;
    occurredAt?: string | number | null;
    raw: any;
  }): Promise<void> {
    const status = String(payload.status || "").toLowerCase();
    if (!status) return;
    // Tìm đơn: ưu tiên mã shop (hỗ trợ hậu tố -P<kiện>), fallback mã vận đơn GHN
    let order = payload.clientCode
      ? await this.prisma.order.findUnique({
          where: { code: payload.clientCode },
        })
      : null;
    if (!order && payload.clientCode) {
      const baseCode = String(payload.clientCode).replace(/-P\d+$/, "");
      order = await this.prisma.order.findUnique({
        where: { code: baseCode },
      });
    }
    if (!order && payload.ghnCode) {
      const shipment = await this.prisma.orderShipment.findUnique({
        where: { shippingOrderCode: String(payload.ghnCode) },
        include: { order: true },
      });
      if (shipment) order = shipment.order;
    }
    if (!order && payload.ghnCode) {
      order = await this.prisma.order.findFirst({
        where: { shippingOrderCode: payload.ghnCode },
      });
    }
    if (!order) {
      this.logger?.warn?.(
        `GHN webhook cho mã lạ: ${payload.clientCode || payload.ghnCode}`,
      );
      return;
    }
    // Keep per-parcel shipment status in sync (multiple warehouses/waybills).
    const ghnCodeResolved = payload.ghnCode ? String(payload.ghnCode) : null;
    if (ghnCodeResolved) {
      await this.prisma.orderShipment
        .updateMany({
          where: { orderId: order.id, shippingOrderCode: String(ghnCodeResolved) },
          data: {
            shippingStatus:
              status === "cancel" ? "CANCELLED" : (status as string),
          },
        })
        .catch(() => {});
    }

    let expectedDeliveryDate: Date | undefined;
    const ed = payload.expectedDelivery;
    if (ed != null && ed !== "") {
      const num = typeof ed === "number" ? ed : Number(ed);
      if (!isNaN(num) && num > 0) {
        expectedDeliveryDate = new Date(num < 1e12 ? num * 1000 : num);
      } else {
        const d = new Date(String(ed));
        if (!isNaN(d.getTime())) expectedDeliveryDate = d;
      }
    }

    // occurredAt cho idempotency: ưu tiên payload, fallback field thời gian trong raw GHN.
    let occurredAt: Date | null = null;
    const rawData = payload.raw?.data ?? payload.raw ?? {};
    const timeCandidates = [
      payload.occurredAt,
      rawData?.UpdatedDate,
      rawData?.updated_date,
      rawData?.CreatedDate,
      rawData?.created_date,
      rawData?.Time,
      rawData?.time,
    ];
    for (const t of timeCandidates) {
      if (t == null || t === "") continue;
      const num = typeof t === "number" ? t : Number(t);
      if (!isNaN(num) && num > 0) {
        occurredAt = new Date(num < 1e12 ? num * 1000 : num);
        break;
      }
      const d = new Date(String(t));
      if (!isNaN(d.getTime())) {
        occurredAt = d;
        break;
      }
    }

    // Idempotency qua ShipmentEvent (bọc try/catch để webhook vẫn chạy
    // khi DB chưa `db push` bảng mới).
    try {
      const dupWhere: any = { orderId: order.id, status };
      if (payload.ghnCode) dupWhere.ghnCode = String(payload.ghnCode);
      if (occurredAt) dupWhere.occurredAt = occurredAt;
      const existing = await (this.prisma as any).shipmentEvent.findFirst({
        where: dupWhere,
      });
      // Event existence does not mean the order transition committed.

      const INCIDENT_STATUSES = [
        "delivery_fail",
        "lost",
        "damage",
        "exception",
      ];
      const RETURN_STATUSES = [
        "waiting_to_return",
        "return",
        "return_transporting",
        "return_sorting",
        "returning",
        "return_fail",
        "returned",
      ];
      const kind =
        INCIDENT_STATUSES.includes(status) || RETURN_STATUSES.includes(status)
          ? "INCIDENT"
          : "TRACKING";

      // GHN hay bắn lại webhook cũ (retry) và bắn muộn trạng thái cũ sau khi đã giao.
      // Chặn 2 trường hợp để timeline/badge không bị spam và không tụt lùi:
      // (kind suy ra 1-1 từ status nên chỉ cần so status).
      const effectiveGhnCode = payload.ghnCode
        ? String(payload.ghnCode)
        : (order.shippingOrderCode ?? null);
      // So dedup với event vận chuyển gần nhất (bỏ qua ghi chú tay và vị trí
      // shipper vì chúng xen giữa làm đứt chuỗi "trùng liên tiếp" ở rule 1).
      const latest = await (this.prisma as any).shipmentEvent.findFirst({
        where: {
          orderId: order.id,
          status: { notIn: ["note", "shipper_location"] },
        },
        orderBy: { createdAt: "desc" },
      });
      const sameJourney =
        !effectiveGhnCode ||
        !latest?.ghnCode ||
        String(latest.ghnCode) === effectiveGhnCode;
      // Event tổng hợp "delivering" do chuyển SHIPPING tạo ra: webhook delivering
      // thật từ GHN tới sau thì enrich vào record đó, không tạo dòng mới.
      let skipCreate = Boolean(existing && occurredAt);
      // 1. Trùng liên tiếp cùng trạng thái trên cùng hành trình -> retry, bỏ qua.
      if (latest && latest.status === status && sameJourney) {
        if (status === "delivering" && latest.raw?.synthetic === true) {
          try {
            // Merge raw để giữ cờ synthetic (webhook delivering kế tiếp còn nhận
            // diện được mà không tạo trùng).
            const prevRaw = latest.raw;
            const incomingRaw = (payload as any).raw;
            const mergedRaw =
              prevRaw &&
              typeof prevRaw === "object" &&
              incomingRaw &&
              typeof incomingRaw === "object"
                ? { ...prevRaw, ...incomingRaw }
                : (incomingRaw ?? prevRaw);
            await (this.prisma as any).shipmentEvent.update({
              where: { id: latest.id },
              data: {
                occurredAt: occurredAt ?? latest.occurredAt ?? new Date(),
                ghnCode: effectiveGhnCode ?? latest.ghnCode ?? null,
                raw: mergedRaw,
              },
            });
            // Rơi tiếp xuống cập nhật expectedDeliveryDate/metadata, nhưng bỏ qua
            // bước tạo event mới để timeline không có 2 dòng "Đang giao hàng".
            skipCreate = true;
          } catch (error) {
            throw error;
          }
        } else {
          skipCreate = true;
        }
      }
      // 1b. Webhook giai đoạn trước giao hàng đến sau khi đơn đã vào luồng giao
      // hàng -> stale/retry, bỏ qua để timeline không tụt lùi (vd GHN bắn lại
      // ready_to_pick sau khi đã delivering).
      if (
        [
          "ready_to_pick",
          "picking",
          "money_collect_picking",
          "picked",
          "storing",
          "transporting",
          "sorting",
        ].includes(status) &&
        sameJourney
      ) {
        const journeyFilter =
          effectiveGhnCode != null
            ? { ghnCode: String(effectiveGhnCode) }
            : { ghnCode: null };
        const alreadyShipping =
          (
            [
              OrderStatus.SHIPPING,
              OrderStatus.DELIVERED,
              OrderStatus.COMPLETED,
            ] as OrderStatus[]
          ).includes(order.status) ||
          (await (this.prisma as any).shipmentEvent.findFirst({
            where: {
              orderId: order.id,
              status: "delivering",
              ...journeyFilter,
            },
            select: { id: true },
          }));
        if (alreadyShipping) {
          return;
        }
      }
      // 2. Trạng thái đầu/giữa hành trình đến muộn sau khi đã giao -> bỏ qua.
      // Không chỉ soi event mới nhất (admin có thể ghi chú sau khi giao), mà kiểm tra
      // trạng thái đơn + toàn bộ lịch sử đã từng giao.
      const EARLY_STATUSES = new Set([
        "ready_to_pick",
        "picking",
        "picked",
        "storing",
        "transporting",
        "sorting",
        "delivering",
        "money_collect_picking",
        "money_collect_delivering",
      ]);
      if (EARLY_STATUSES.has(status) && sameJourney) {
        const deliveredBefore =
          order.status === OrderStatus.DELIVERED ||
          order.status === OrderStatus.COMPLETED ||
          String(order.shippingStatus || "").toLowerCase() === "delivered" ||
          (await (this.prisma as any).shipmentEvent.findFirst({
            where: {
              orderId: order.id,
              OR: [{ kind: "POD" }, { status: "delivered" }, { status: "pod" }],
            },
            select: { id: true },
          }));
        if (deliveredBefore) {
          return;
        }
      }

      if (!skipCreate) {
        await (this.prisma as any).shipmentEvent.create({
          data: {
            orderId: order.id,
            ghnCode: payload.ghnCode
              ? String(payload.ghnCode)
              : (order.shippingOrderCode ?? null),
            status,
            kind,
            occurredAt,
            raw: payload.raw,
          },
        });
      }
    } catch (e) {
      this.logger?.warn?.(
        `ShipmentEvent write failed (${order.code}): ${(e as Error).message}`,
      );
      throw e;
    }

    // Tránh badge GHN báo "delivered" trong khi đơn chưa DELIVERED bởi shipper nhà.
    const safeShippingStatus =
      status === "delivered" &&
      order.status !== OrderStatus.DELIVERED &&
      order.status !== OrderStatus.COMPLETED
        ? order.shippingStatus
        : status;
    // Đọc lại metadata mới nhất để không ghi đè dữ liệu luồng khác vừa ghi
    // (GPS shipper, cờ mail...) bằng snapshot cũ đọc từ đầu hàm.
    const freshMeta = await this.prisma.order.findUnique({
      where: { id: order.id },
      select: { shippingMetadata: true },
    });
    const freshMetadata =
      typeof freshMeta?.shippingMetadata === "object" &&
      freshMeta?.shippingMetadata !== null
        ? (freshMeta.shippingMetadata as any)
        : {};
    await this.prisma.order.update({
      where: { id: order.id },
      data: {
        shippingStatus: safeShippingStatus,
        expectedDeliveryDate,
        shippingMetadata: {
          ...freshMetadata,
          lastWebhook: payload.raw,
        },
      },
    });

    // Giao thất bại: báo khách ngay để hẹn lại (dedup theo lý do bên trong).
    if (status === "delivery_fail") {
      const rawData = payload.raw?.data ?? payload.raw ?? {};
      const reason =
        rawData?.Reason ||
        rawData?.Description ||
        rawData?.reason ||
        rawData?.Note ||
        undefined;
      void this.emailService
        ?.sendShipmentUpdate(order.id, "failed", {
          reason: typeof reason === "string" ? reason : undefined,
        })
        .catch(() => {});
    }

    // Chế độ mặc định: shipper nhà làm chuẩn trạng thái đơn. Webhook GHN
    // chỉ ghi timeline tham khảo ở trên, không tự đổi order.status,
    // không tự đánh COD PAID. Bật GHN_WEBHOOK_STATUS_SYNC=true để về
    // hành vi cũ (GHN tự đẩy trạng thái đơn).
    if (process.env.GHN_WEBHOOK_STATUS_SYNC !== "true") {
      this.logger?.log?.(
        `[GHN Webhook] Timeline-only mode: recorded event ${status} for ${order.code}, skipped order status sync`,
      );
      return;
    }

    // Multi-parcel orders only become DELIVERED when every parcel is delivered.
    if (status === "delivered") {
      const shipments = await this.prisma.orderShipment.findMany({
        where: { orderId: order.id, shippingOrderCode: { not: null } },
        select: { shippingStatus: true },
      });
      if (
        shipments.length > 1 &&
        shipments.some((s) => s.shippingStatus !== "delivered")
      ) {
        this.logger?.log?.(
          `[GHN Webhook] ${order.code} còn kiện chưa giao xong, chưa chuyển DELIVERED`,
        );
        return;
      }
    }

    // Webhook GHN ở chế độ SYNC cũ: vẫn tôn trọng guard thanh toán của
    // updateOrderStatus (đơn online chưa trả thì warn thay vì cố giao).
    const moveTo = async (s: OrderStatus, reason?: string) => {
      try {
        await this.updateOrderStatus(
          order.id,
          { status: s, reason } as any,
          undefined,
        );
        order.status = s;
      } catch (e) {
        this.logger?.warn?.(
          `GHN auto-transition ${order.code} -> ${s} thất bại: ${(e as Error).message}`,
        );
        throw e;
      }
    };

    // Đi từng nấc để qua được VALID_TRANSITIONS (PAID/CONFIRMED->PROCESSING->SHIPPING->DELIVERED).
    // Đơn online đã trả (PAID) cũng phải tiến được khi GHN đã lấy hàng (review P1.10).
    if (
      [
        "picking",
        "picked",
        "storing",
        "transporting",
        "sorting",
        "delivering",
        "money_collect_picking",
        "money_collect_delivering",
      ].includes(status)
    ) {
      if (order.status === OrderStatus.PAID)
        await moveTo(OrderStatus.PROCESSING);
      if (order.status === OrderStatus.CONFIRMED)
        await moveTo(OrderStatus.PROCESSING);
      if (order.status === OrderStatus.PROCESSING)
        await moveTo(OrderStatus.SHIPPING);
    } else if (status === "delivered") {
      // COD đánh PAID nằm trong updateOrderStatus (chỉ khi DELIVERED thật).
      if (order.status === OrderStatus.PAID)
        await moveTo(OrderStatus.PROCESSING);
      if (order.status === OrderStatus.CONFIRMED)
        await moveTo(OrderStatus.PROCESSING);
      if (order.status === OrderStatus.PROCESSING)
        await moveTo(OrderStatus.SHIPPING);
      if (order.status === OrderStatus.SHIPPING) {
        await moveTo(OrderStatus.DELIVERED);
      }
    } else if (status === "delivery_fail") {
      // Giữ SHIPPING để giao lại, chỉ ghi INCIDENT (đã ghi ở trên).
      if (order.status === OrderStatus.PAID)
        await moveTo(OrderStatus.PROCESSING);
      if (order.status === OrderStatus.CONFIRMED)
        await moveTo(OrderStatus.PROCESSING);
      if (order.status === OrderStatus.PROCESSING)
        await moveTo(OrderStatus.SHIPPING);
    } else if (["lost", "damage"].includes(status)) {
      if (order.status === OrderStatus.SHIPPING) {
        await moveTo(
          OrderStatus.FAILED,
          `GHN báo ${status === "lost" ? "thất lạc" : "hư hỏng"} (${order.shippingOrderCode || ""})`,
        );
      }
    }
    // Nhóm return: chỉ ghi event, admin quyết hoàn tiền thủ công.
  }

  /**
   * Khách tự xác nhận đã nhận hàng: DELIVERED -> COMPLETED.
   * Chỉ chính chủ đơn (hoặc ADMIN) được gọi.
   */
  async confirmReceipt(orderId: string, userId?: string, role?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    const uid = userId;
    if (role !== "ADMIN" && (!uid || (order as any).userId !== uid)) {
      throw new HttpException(
        { success: false, message: "Bạn không có quyền xác nhận đơn này" },
        HttpStatus.FORBIDDEN,
      );
    }
    if (order.status !== OrderStatus.DELIVERED) {
      throw new HttpException(
        {
          success: false,
          message: "Chỉ xác nhận được đơn đã giao (DELIVERED)",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const updated = await this.updateOrderStatus(
      orderId,
      {
        status: OrderStatus.COMPLETED,
        reason: "Khách hàng xác nhận đã nhận hàng",
      } as any,
      uid,
    );
    await (this.prisma as any).shipmentEvent
      .create({
        data: {
          orderId,
          status: "customer_confirmed",
          kind: "TRACKING",
          message: "Khách hàng xác nhận đã nhận hàng",
          createdBy: uid || null,
        },
      })
      .catch((e: any) =>
        this.logger?.warn?.(
          `Không ghi được event xác nhận nhận hàng: ${e?.message}`,
        ),
      );
    return updated;
  }

  /** Ghi chú vận hành của admin lên timeline (giao lại, liên hệ khách...). */
  async addShipmentNote(orderId: string, message: string, userId?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    const text = (message || "").trim();
    if (!text)
      throw new HttpException(
        { success: false, message: "Nội dung ghi chú là bắt buộc" },
        HttpStatus.BAD_REQUEST,
      );
    return (this.prisma as any).shipmentEvent.create({
      data: {
        orderId,
        ghnCode: order.shippingOrderCode ?? null,
        status: "note",
        kind: "NOTE",
        message: text.slice(0, 2000),
        createdBy: userId || null,
      },
    });
  }

  /**
   * Shipper/admin chụp ảnh POD xác nhận đã giao. Upload Cloudinary ở controller,
   * service chỉ nhận URLs. Nếu đơn đang SHIPPING -> tiến DELIVERED (+ mark COD PAID).
   */
  async addDeliveryProof(
    orderId: string,
    dto: { photoUrls: string[]; note?: string },
    userId?: string,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { payments: true },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    const urls = (dto.photoUrls || [])
      .map((u) => String(u).trim())
      .filter(Boolean)
      .slice(0, 5);
    if (urls.length === 0) {
      throw new HttpException(
        { success: false, message: "Cần ít nhất 1 ảnh xác nhận giao hàng" },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (
      order.status !== OrderStatus.SHIPPING &&
      order.status !== OrderStatus.DELIVERED
    ) {
      throw new HttpException(
        {
          success: false,
          message: "Chỉ chụp ảnh xác nhận cho đơn đang giao hoặc đã giao",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const proof = await (this.prisma as any).deliveryProof.create({
      data: {
        orderId,
        photoUrls: urls,
        note: dto.note?.slice(0, 2000) || null,
        capturedBy: userId || null,
      },
    });
    await (this.prisma as any).shipmentEvent.create({
      data: {
        orderId,
        ghnCode: order.shippingOrderCode ?? null,
        status: "pod",
        kind: "POD",
        message:
          dto.note?.slice(0, 2000) ||
          `Đã chụp ${urls.length} ảnh xác nhận giao hàng`,
        createdBy: userId || null,
      },
    });
    // Chuyển DELIVERED qua updateOrderStatus: COD tự đánh PAID + ghi lịch sử
    // thu tiền ngay trong transaction ở đó (an toàn hơn đánh rời bên ngoài).
    if (order.status === OrderStatus.SHIPPING) {
      try {
        await this.updateOrderStatus(
          orderId,
          { status: OrderStatus.DELIVERED } as any,
          userId,
          { skipPaymentCheck: true },
        );
      } catch (e) {
        this.logger?.warn?.(
          `POD auto DELIVERED ${order.code} thất bại: ${(e as Error).message}`,
        );
      }
    }
    // Đơn đã DELIVERED (chụp bổ sung, hoặc giao từ trước khi có đồng bộ
    // shippingStatus): đảm bảo phía giao hàng hiển thị "Giao thành công".
    if (
      order.status === OrderStatus.DELIVERED &&
      String((order as any).shippingStatus || "").toLowerCase() !== "delivered"
    ) {
      await this.prisma.order.update({
        where: { id: orderId },
        data: { shippingStatus: "delivered" },
      });
    }
    return proof;
  }

  /** Timeline gộp: GHN events + POD + lịch sử trạng thái đơn. */
  async getShipmentTimeline(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    const [events, proofs, history] = await Promise.all([
      (this.prisma as any).shipmentEvent.findMany({
        where: { orderId },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
      (this.prisma as any).deliveryProof.findMany({
        where: { orderId },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.orderStatusHistory.findMany({
        where: { orderId },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    ]);
    return { events, proofs, history };
  }

  /**
   * Admin phân công shipper cụ thể cho đơn (trước hoặc trong lúc giao).
   * Chỉ chấp nhận shipper role SHIPPER có hồ sơ đang hoạt động.
   */
  async assignShipper(
    orderId: string,
    shipperId: string,
    adminId?: string,
  ): Promise<OrderResponseDto> {
    if (!shipperId) {
      throw new HttpException(
        { success: false, message: "Vui lòng chọn shipper" },
        HttpStatus.BAD_REQUEST,
      );
    }
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, assignedShipperId: true },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    if (
      (
        [
          OrderStatus.DELIVERED,
          OrderStatus.COMPLETED,
          OrderStatus.CANCELED,
          OrderStatus.FAILED,
          OrderStatus.REFUNDED,
        ] as OrderStatus[]
      ).includes(order.status)
    ) {
      throw new HttpException(
        {
          success: false,
          message: "Đơn đã giao/hoàn tất/hủy, không thể phân công shipper",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const shipper: any =
      await this.shippersService!.getActiveShipperById(shipperId);
    if (order.assignedShipperId === shipperId)
      return this.getOrderById(orderId);
    const profile = shipper?.shipperProfile;
    const label = `${shipper?.name || shipper?.email || "Shipper"}${profile?.phone ? ` · ${profile.phone}` : ""}${profile?.vehiclePlate ? ` · ${profile.vehiclePlate}` : ""}`;
    await this.prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: { assignedShipperId: shipperId } as any,
      });
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: order.status,
          toStatus: order.status,
          changedBy: adminId || null,
          reason: `Phân công shipper ${label}`,
        },
      });
    });
    await (this.prisma as any).shipmentEvent
      .create({
        data: {
          orderId,
          status: "assign_shipper",
          kind: "TRACKING",
          message: `Admin phân công shipper ${label}`,
          createdBy: adminId || null,
        },
      })
      .catch((e: any) =>
        this.logger?.warn?.(
          `Không ghi được event phân công shipper: ${e?.message}`,
        ),
      );
    return this.getOrderById(orderId);
  }

  /**
   * Admin chủ động phân công lại shipper cho đơn (nếu shipper cũ bận/sự cố).
   */
  async reassignShipper(orderId: string, adminId?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, assignedShipperId: true },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    const prevShipperId = (order as any).assignedShipperId || null;
    // Phân lại hoàn toàn ngẫu nhiên (chọn shipper khác hoặc cùng shipper nếu ít người)
    // Để force shipper khác, có thể thêm logic lọc exclude.
    await this.prisma.order.update({
      where: { id: orderId },
      data: { assignedShipperId: null } as any,
    });
    const nextId = await this.assignRandomShipperIfNeeded(
      orderId,
      this.prisma,
      adminId,
    );
    if (!nextId && prevShipperId) {
      // Không còn shipper rảnh: trả lại người cũ để đơn không bị mồ côi.
      await this.prisma.order.update({
        where: { id: orderId },
        data: { assignedShipperId: prevShipperId } as any,
      });
      throw new HttpException(
        {
          success: false,
          message: "Hiện không có shipper khả dụng, giữ nguyên người cũ",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    return { success: true, shipperId: nextId };
  }

  private async assignRandomShipperIfNeeded(
    orderId: string,
    tx?: any,
    actorId?: string,
  ) {
    if (!this.shippersService) return null;
    const client = tx || this.prisma;
    const order = await client.order.findUnique({
      where: { id: orderId },
      select: { id: true, code: true, status: true, assignedShipperId: true },
    });
    if (!order || order.assignedShipperId)
      return order?.assignedShipperId || null;
    const shipper =
      await this.shippersService.getLeastBusyActiveShipper(client);
    if (!shipper) {
      this.logger.warn(
        `Không có shipper active để phân công đơn ${order?.code || orderId}`,
      );
      return null;
    }
    await client.order.update({
      where: { id: orderId },
      data: { assignedShipperId: shipper.id } as any,
    });
    await client.orderStatusHistory
      .create({
        data: {
          orderId,
          fromStatus: order.status,
          toStatus: order.status,
          changedBy: actorId || "SYSTEM",
          reason: `Tự động phân công shipper ${shipper.name || shipper.email}`,
        },
      })
      .catch((e: any) =>
        this.logger.warn(
          `Không ghi được lịch sử phân công shipper: ${e?.message}`,
        ),
      );
    // Hiện lên timeline vận chuyển để khách/shipper biết ai giao.
    await (client.shipmentEvent || this.prisma.shipmentEvent)
      .create({
        data: {
          orderId,
          status: "assign_shipper",
          kind: "TRACKING",
          message:
            `Đã phân công shipper ${shipper.name || shipper.email || ""}`.trim(),
          createdBy: actorId || "SYSTEM",
        },
      })
      .catch((e: any) =>
        this.logger.warn(
          `Không ghi được event phân công shipper: ${e?.message}`,
        ),
      );
    return shipper.id;
  }

  /**
   * Hàng/vận đơn cho app shipper: admin xem toàn bộ, shipper chỉ xem đơn được phân công.
   */
  async getDeliveryQueue(user?: { userId?: string; role?: string }) {
    const where: any = {
      // userId rỗng thì không khớp ai (Prisma bỏ qua undefined sẽ lộ hết đơn)
      assignedShipperId: user?.userId || "__NONE__",
      NOT: {
        status: OrderStatus.CANCELED,
      },
    };
    // Admin xem được toàn bộ hàng chờ (userId JWT luôn tồn tại nên
    // không thể dùng !user.userId để nhận diện admin).
    if (user?.role === "ADMIN") {
      delete where.assignedShipperId;
    }

    const orders = await this.prisma.order.findMany({
      where,
      select: {
        id: true,
        code: true,
        status: true,
        total: true,
        shippingOrderCode: true,
        shippingStatus: true,
        expectedDeliveryDate: true,
        shippingAddress: true,
        createdAt: true,
        assignedShipperId: true,
        assignedShipper: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            shipperProfile: true,
          },
        },
        payments: { select: { provider: true, status: true, amount: true } },
        deliveryProofs: {
          select: {
            id: true,
            photoUrls: true,
            note: true,
            capturedBy: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
        },
        items: {
          select: {
            id: true,
            quantity: true,
            price: true,
            variant: {
              select: {
                id: true,
                sku: true,
                attributes: true,
                product: {
                  select: {
                    id: true,
                    name: true,
                    images: {
                      select: { url: true },
                      orderBy: [{ isPrimary: "desc" }, { displayOrder: "asc" }],
                      take: 1,
                    },
                  },
                },
              },
            },
          },
        },
        _count: { select: { items: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return orders.map((o: any) => ({
      ...o,
      total: o.total != null ? o.total.toString() : null,
      // Ảnh POD shipper đã chụp (shipper/page hiển thị sau khi giao xong)
      proofs: (o.deliveryProofs || []).map((p: any) => ({
        id: p.id,
        photoUrls: Array.isArray(p.photoUrls) ? p.photoUrls : [],
        note: p.note ?? null,
        capturedBy: p.capturedBy ?? null,
        createdAt: p.createdAt,
      })),
      deliveryProofs: undefined,
      payments: (o.payments || []).map((p: any) => ({
        ...p,
        amount: p.amount != null ? p.amount.toString() : null,
      })),
      assignedShipper:
        this.shippersService?.toPublicShipper(o.assignedShipper) || null,
      // Danh sách món gọn cho shipper (ảnh + tên + SL), BigInt ép string.
      items: (o.items || []).map((it: any) => ({
        id: it.id,
        quantity: it.quantity,
        price: it.price != null ? it.price.toString() : null,
        sku: it.variant?.sku || null,
        attributes: it.variant?.attributes || null,
        productName: it.variant?.product?.name || "Sản phẩm không xác định",
        imageUrl: it.variant?.product?.images?.[0]?.url || null,
      })),
    }));
  }

  /**
   * Shipper cập nhật vị trí GPS hiện tại để admin/user theo dõi trên timeline/map.
   */
  async updateShipperLocation(
    orderId: string,
    dto: { lat: number; lng: number; accuracy?: number },
    userId?: string,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    const lat = Number(dto.lat);
    const lng = Number(dto.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new HttpException(
        { success: false, message: "Tọa độ shipper không hợp lệ" },
        HttpStatus.BAD_REQUEST,
      );
    }
    const location = {
      lat,
      lng,
      accuracy: dto.accuracy != null ? Number(dto.accuracy) : null,
      updatedAt: new Date().toISOString(),
      shipperId: userId || null,
    };
    await this.prisma.order.update({
      where: { id: orderId },
      data: {
        shippingMetadata: {
          ...(typeof order.shippingMetadata === "object" &&
          order.shippingMetadata !== null
            ? (order.shippingMetadata as any)
            : {}),
          currentLocation: location,
        },
      },
    });
    return (this.prisma as any).shipmentEvent.create({
      data: {
        orderId,
        ghnCode: order.shippingOrderCode ?? null,
        status: "shipper_location",
        kind: "TRACKING",
        message: `Shipper cập nhật vị trí: ${lat}, ${lng}`,
        raw: location,
        createdBy: userId || null,
      },
    });
  }

  private async createExchangeReplacementOrder(
    tx: any,
    original: any,
    exchange: any,
    items: Array<{ variantId: string; quantity: number }>,
  ) {
    if (!items?.length)
      throw new HttpException(
        "Cần chọn sản phẩm thay thế cho yêu cầu đổi hàng",
        HttpStatus.BAD_REQUEST,
      );
    const variantIds = [...new Set(items.map((i) => i.variantId))];
    const variants = await tx.variant.findMany({
      where: { id: { in: variantIds } },
      include: { product: true },
    });
    const parsed = items.map((i) => {
      const quantity = Number(i.quantity);
      const variant = variants.find((v: any) => v.id === i.variantId);
      if (!variant)
        throw new HttpException(
          "Sản phẩm thay thế không tồn tại",
          HttpStatus.BAD_REQUEST,
        );
      if (!Number.isInteger(quantity) || quantity <= 0)
        throw new HttpException(
          "Số lượng sản phẩm thay thế không hợp lệ",
          HttpStatus.BAD_REQUEST,
        );
      return { variantId: i.variantId, quantity, variant };
    });
    const plan = await this.orderStock.planWarehouses(tx, parsed);
    const shipmentRows = plan.shipments.map((s: any, idx: number) => {
      let parcel: any = null;
      try {
        parcel = this.shippingService.buildParcel(
          s.items.map((si: any) => ({
            quantity: si.quantity,
            variant: variants.find((v: any) => v.id === si.variantId),
          })),
        );
      } catch {
        parcel = null;
      }
      return {
        warehouseId: s.warehouseId,
        sequence: idx + 1,
        parcel,
        items: s.items,
        fee: 0,
        fromDistrictId: s.warehouse.ghnDistrictId,
        shopId: s.warehouse.ghnShopId,
      };
    });
    const address = original.shippingAddress || {};
    const legacySingle =
      shipmentRows.length === 1 && shipmentRows[0].parcel
        ? {
            parcel: shipmentRows[0].parcel,
            warehouseId: shipmentRows[0].warehouseId,
            fromDistrictId: shipmentRows[0].fromDistrictId,
            shopId: shipmentRows[0].shopId,
          }
        : {};
    const replacement = await tx.order.create({
      data: {
        code: `ORDEX${randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase()}`,
        userId: original.userId || null,
        status: OrderStatus.CONFIRMED,
        total: 0n,
        discountAmount: 0n,
        vatAmount: 0n,
        shippingFee: 0n,
        shippingFeeReal: 0n,
        shippingAddress: address,
        billingAddress: original.billingAddress || address,
        shippingMetadata: {
          exchangeCode: exchange.code,
          originalOrderId: original.id,
          shipments: shipmentRows,
          ...legacySingle,
        } as any,
        items: {
          create: parsed.map((p: any) => ({
            variantId: p.variantId,
            price: 0n,
            quantity: p.quantity,
            taxRate: 0,
            taxAmount: 0n,
            discountAllocated: 0n,
          })),
        },
        payments: {
          create: [
            {
              provider: "OTHER" as any,
              amount: 0n,
              currency: "VND",
              status: "PAID" as any,
              settledAmount: 0n,
              settledAt: new Date(),
            },
          ],
        },
        shipments: {
          create: shipmentRows.map((s: any) => ({
            warehouseId: s.warehouseId,
            sequence: s.sequence,
            parcel: s.parcel || undefined,
            items: s.items,
            fee: 0n,
            metadata: {
              fromDistrictId: s.fromDistrictId,
              shopId: s.shopId,
            } as any,
          })),
        },
      } as any,
    });
    await this.orderStock.reserveAllocations(
      tx,
      replacement.id,
      plan.allocations,
    );
    return replacement;
  }

  /** Tạo yêu cầu đổi hàng (khách/admin) gắn đơn gốc; chờ admin duyệt. */
  async createExchangeRequest(
    orderId: string,
    dto: {
      reason: string;
      note?: string;
      returnItems: Array<{ variantId: string; quantity: number }>;
      replacementItems: Array<{ variantId: string; quantity: number }>;
      idempotencyKey?: string;
    },
    userId?: string,
  ) {
    if (!dto.reason?.trim())
      throw new HttpException("Cần lý do đổi hàng", HttpStatus.BAD_REQUEST);
    if (!dto.returnItems?.length)
      throw new HttpException(
        "Cần chọn sản phẩm cần đổi trả",
        HttpStatus.BAD_REQUEST,
      );
    return this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { items: true, stockAllocations: true, refundRequests: { include: { items: true } } },
      });
      if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
      if (!["DELIVERED", "COMPLETED"].includes(String(order.status)))
        throw new HttpException(
          "Chỉ tạo đổi hàng cho đơn đã giao/hoàn thành",
          HttpStatus.BAD_REQUEST,
        );
      const key = dto.idempotencyKey
        ? `exchange:${orderId}:${dto.idempotencyKey}`
        : null;
      if (key) {
        const prior = await tx.exchangeRequest.findUnique({
          where: { idempotencyKey: key },
        });
        if (prior) return prior;
      }
      // Kiểm tra hạn mức đổi trả: trừ hàng đã trả, hàng đang trong yêu cầu
      // đổi/hoàn khác để không đổi trùng một sản phẩm nhiều lần.
      const returnedByVariant = new Map<string, number>();
      for (const a of order.stockAllocations || []) {
        returnedByVariant.set(
          a.variantId,
          (returnedByVariant.get(a.variantId) || 0) +
            Number(a.returnedQuantity || 0),
        );
      }
      for (const r of order.refundRequests || []) {
        if (
          ["PENDING", "APPROVED", "PROCESSING", "EXECUTED", "COMPLETED"].includes(
            r.status,
          )
        ) {
          for (const ri of r.items || []) {
            returnedByVariant.set(
              ri.variantId,
              (returnedByVariant.get(ri.variantId) || 0) + ri.quantity,
            );
          }
        }
      }
      const activeExchanges = await tx.exchangeRequest.findMany({
        where: {
          originalOrderId: orderId,
          status: { in: ["REQUESTED", "APPROVED"] },
        },
      });
      for (const ex of activeExchanges) {
        for (const ri of (ex.returnItems as any[]) || []) {
          returnedByVariant.set(
            ri.variantId,
            (returnedByVariant.get(ri.variantId) || 0) + Number(ri.quantity),
          );
        }
      }
      const requestedByVariant = new Map<string, number>();
      for (const ri of dto.returnItems) {
        const qty = Number(ri.quantity);
        if (!Number.isInteger(qty) || qty <= 0)
          throw new HttpException(
            "Số lượng đổi trả không hợp lệ",
            HttpStatus.BAD_REQUEST,
          );
        const orderItem = order.items.find(
          (it: any) => it.variantId === ri.variantId,
        );
        if (!orderItem)
          throw new HttpException(
            "Sản phẩm đổi trả không thuộc đơn",
            HttpStatus.BAD_REQUEST,
          );
        const totalReq = (requestedByVariant.get(ri.variantId) || 0) + qty;
        const remaining =
          orderItem.quantity - (returnedByVariant.get(ri.variantId) || 0);
        if (totalReq > remaining)
          throw new HttpException(
            `Số lượng đổi trả vượt số còn lại của sản phẩm (còn ${Math.max(0, remaining)})`,
            HttpStatus.BAD_REQUEST,
          );
        requestedByVariant.set(ri.variantId, totalReq);
      }
      if (!dto.replacementItems?.length)
        throw new HttpException(
          "Cần chọn sản phẩm thay thế",
          HttpStatus.BAD_REQUEST,
        );
      const replVariantIds = [
        ...new Set(dto.replacementItems.map((i) => i.variantId)),
      ];
      const replVariants = await tx.variant.findMany({
        where: { id: { in: replVariantIds } },
      });
      if (replVariants.length !== replVariantIds.length)
        throw new HttpException(
          "Sản phẩm thay thế không tồn tại",
          HttpStatus.BAD_REQUEST,
        );
      for (const ri of dto.replacementItems) {
        if (!Number.isInteger(Number(ri.quantity)) || Number(ri.quantity) <= 0)
          throw new HttpException(
            "Số lượng sản phẩm thay thế không hợp lệ",
            HttpStatus.BAD_REQUEST,
          );
      }
      const exchange = await tx.exchangeRequest.create({
        data: {
          code: `EX${randomUUID().replace(/-/g, "").slice(0, 14).toUpperCase()}`,
          originalOrderId: orderId,
          userId: order.userId || userId || null,
          status: "REQUESTED",
          reason: dto.reason.trim(),
          note: dto.note?.trim() || null,
          idempotencyKey: key,
          returnItems: dto.returnItems as any,
          replacementItems: dto.replacementItems as any,
          events: {
            create: {
              action: "CREATED",
              toStatus: "REQUESTED",
              note: dto.reason.trim(),
              createdBy: userId || null,
            },
          },
        },
      });
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: order.status,
          toStatus: order.status,
          changedBy: userId || null,
          reason: `Tạo yêu cầu đổi hàng ${exchange.code}`,
        },
      });
      return exchange;
    });
  }

  /** Admin duyệt/từ chối yêu cầu đổi hàng; duyệt sẽ tạo đơn thay thế liên kết. */
  async reviewExchange(
    exchangeId: string,
    dto: { action: "approve" | "reject"; note?: string },
    adminId?: string,
  ) {
    if (!["approve", "reject"].includes(dto.action))
      throw new HttpException("Thao tác không hợp lệ", HttpStatus.BAD_REQUEST);
    return this.prisma.$transaction(async (tx: any) => {
      const initial = await tx.exchangeRequest.findUnique({
        where: { id: exchangeId },
      });
      if (!initial) throw new NotFoundException("Không tìm thấy yêu cầu đổi hàng");
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${initial.originalOrderId} FOR UPDATE`;
      const exchange = await tx.exchangeRequest.findUniqueOrThrow({
        where: { id: exchangeId },
      });
      if (exchange.status !== "REQUESTED")
        throw new HttpException(
          "Yêu cầu đổi hàng đã được xử lý",
          HttpStatus.CONFLICT,
        );
      if (dto.action === "reject") {
        const rejected = await tx.exchangeRequest.update({
          where: { id: exchangeId },
          data: {
            status: "REJECTED",
            reviewedBy: adminId || null,
            reviewedAt: new Date(),
            note: dto.note?.trim() || exchange.note,
          },
          include: { originalOrder: { select: { id: true, code: true, status: true } } },
        });
        await tx.exchangeEvent.create({
          data: {
            exchangeId,
            action: "REJECTED",
            fromStatus: "REQUESTED",
            toStatus: "REJECTED",
            note: dto.note?.trim() || null,
            createdBy: adminId || null,
          },
        });
        return rejected;
      }
      const original = await tx.order.findUnique({
        where: { id: exchange.originalOrderId },
      });
      if (!original) throw new NotFoundException("Không tìm thấy đơn gốc");
      const replacement = await this.createExchangeReplacementOrder(
        tx,
        original,
        exchange,
        (exchange.replacementItems as any[]) || [],
      );
      const approved = await tx.exchangeRequest.update({
        where: { id: exchangeId },
        data: {
          status: "APPROVED",
          replacementOrderId: replacement.id,
          reviewedBy: adminId || null,
          reviewedAt: new Date(),
          note: dto.note?.trim() || exchange.note,
        },
        include: {
          originalOrder: { select: { id: true, code: true, status: true } },
          replacementOrder: { select: { id: true, code: true, status: true } },
        },
      });
      await tx.exchangeEvent.create({
        data: {
          exchangeId,
          action: "APPROVED",
          fromStatus: "REQUESTED",
          toStatus: "APPROVED",
          note: `Tạo đơn thay thế ${replacement.code}`,
          createdBy: adminId || null,
        },
      });
      await tx.orderStatusHistory.create({
        data: {
          orderId: exchange.originalOrderId,
          fromStatus: original.status,
          toStatus: original.status,
          changedBy: adminId || null,
          reason: `Duyệt đổi hàng ${exchange.code} → đơn thay thế ${replacement.code}`,
        },
      });
      return approved;
    });
  }

  /** Admin nhận hàng đổi trả theo phân bổ kho; nhập kho + cập nhật trạng thái RECEIVED. */
  async receiveExchange(
    exchangeId: string,
    dto: {
      allocations: Array<{
        allocationId: string;
        quantity: number;
        disposition: "SELLABLE" | "DAMAGED";
        serials?: string[];
      }>;
      note?: string;
      idempotencyKey: string;
    },
    actorId: string,
  ) {
    if (!dto.idempotencyKey || !dto.allocations?.length)
      throw new HttpException(
        "Cần danh sách phân bổ nhận trả và khóa idempotency",
        HttpStatus.BAD_REQUEST,
      );
    return this.prisma.$transaction(async (tx: any) => {
      const initial = await tx.exchangeRequest.findUnique({
        where: { id: exchangeId },
      });
      if (!initial) throw new NotFoundException("Không tìm thấy yêu cầu đổi hàng");
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${initial.originalOrderId} FOR UPDATE`;
      const exchange = await tx.exchangeRequest.findUniqueOrThrow({
        where: { id: exchangeId },
      });
      if (exchange.status !== "APPROVED")
        throw new HttpException(
          exchange.status === "RECEIVED"
            ? "Đã nhận hàng đổi trả trước đó"
            : "Chỉ nhận hàng sau khi yêu cầu đổi được duyệt",
          HttpStatus.CONFLICT,
        );
      const expected = new Map<string, number>();
      for (const ri of (exchange.returnItems as any[]) || []) {
        expected.set(
          ri.variantId,
          (expected.get(ri.variantId) || 0) + Number(ri.quantity),
        );
      }
      const got = new Map<string, number>();
      const allAllocs = await tx.orderStockAllocation.findMany({
        where: { orderId: exchange.originalOrderId },
      });
      for (const a of dto.allocations) {
        const alloc = allAllocs.find((x: any) => x.id === a.allocationId);
        if (!alloc)
          throw new HttpException(
            "Phân bổ kho không thuộc đơn gốc",
            HttpStatus.BAD_REQUEST,
          );
        got.set(
          alloc.variantId,
          (got.get(alloc.variantId) || 0) + Number(a.quantity),
        );
      }
      for (const [variantId, qty] of expected) {
        if ((got.get(variantId) || 0) !== qty)
          throw new HttpException(
            "Số lượng nhận trả chưa khớp yêu cầu đổi hàng",
            HttpStatus.BAD_REQUEST,
          );
      }
      const receipts: any[] = [];
      for (let i = 0; i < dto.allocations.length; i++) {
        const a = dto.allocations[i];
        const receipt = await this.orderStock.receiveReturn(
          tx,
          exchange.originalOrderId,
          {
            allocationId: a.allocationId,
            quantity: Number(a.quantity),
            disposition: a.disposition,
            serials: a.serials,
            note:
              dto.note?.trim() ||
              `Nhận hàng đổi trả ${exchange.code}`,
            idempotencyKey: `${dto.idempotencyKey}:${i}`,
          },
          actorId,
        );
        receipts.push(receipt);
      }
      await this.loyaltyService?.revokeOrderPoints(
        exchange.originalOrderId,
        tx,
        {
          full: false,
          idempotencyKey: `exchange-return-points-${exchange.id}`,
        },
      );
      const received = await tx.exchangeRequest.update({
        where: { id: exchangeId },
        data: {
          status: "RECEIVED",
          receivedAt: new Date(),
          receivedItems: dto.allocations as any,
        },
        include: {
          originalOrder: { select: { id: true, code: true, status: true } },
          replacementOrder: { select: { id: true, code: true, status: true } },
        },
      });
      await tx.exchangeEvent.create({
        data: {
          exchangeId,
          action: "RECEIVED",
          fromStatus: "APPROVED",
          toStatus: "RECEIVED",
          note: dto.note?.trim() || `Nhận ${receipts.length} dòng hàng đổi trả`,
          createdBy: actorId,
        },
      });
      return { exchange: received, receipts };
    });
  }

  async listExchangesForOrder(orderId: string) {
    return this.prisma.exchangeRequest.findMany({
      where: {
        OR: [{ originalOrderId: orderId }, { replacementOrderId: orderId }],
      },
      include: {
        originalOrder: { select: { id: true, code: true, status: true, total: true } },
        replacementOrder: { select: { id: true, code: true, status: true, total: true } },
        events: { orderBy: { createdAt: "asc" } },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  async listExchanges(status?: string) {
    return this.prisma.exchangeRequest.findMany({
      where: status ? { status } : {},
      include: {
        originalOrder: { select: { id: true, code: true, status: true, total: true } },
        replacementOrder: { select: { id: true, code: true, status: true, total: true } },
        events: { orderBy: { createdAt: "asc" } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  }

  /**
   * Hoàn tiền đa kênh: COD đã giao cho phép hoàn vào ví, BANK_TRANSFER qua SePay,
   * VNPay/MoMo/guest qua thủ công. Pending chiếm hạn mức chống hoàn vượt.
   */
  async requestRefund(
    orderId: string,
    dto: {
      reason: string;
      method?: string;
      bankInfo?: any;
      amount?: number;
      idempotencyKey?: string;
      items?: Array<{
        orderItemId?: string;
        variantId?: string;
        quantity: number;
        allocationId?: string;
      }>;
    },
    userId?: string,
  ) {
    if (
      dto.idempotencyKey !== undefined &&
      (typeof dto.idempotencyKey !== "string" || dto.idempotencyKey.length > 60)
    )
      throw new HttpException(
        "Khóa hoàn tiền không hợp lệ",
        HttpStatus.BAD_REQUEST,
      );
    if (!dto.reason?.trim())
      throw new HttpException("Cần lý do hoàn tiền", HttpStatus.BAD_REQUEST);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          payments: true,
          items: true,
          stockAllocations: true,
        },
      });
      if (!order) throw new NotFoundException("Không tìm thấy đơn");
      if (
        !["DELIVERED", "COMPLETED", "FAILED", "CANCELED", "REFUNDED"].includes(
          order.status,
        )
      )
        throw new HttpException(
          "Đơn chưa đủ điều kiện hoàn tiền",
          HttpStatus.BAD_REQUEST,
        );
      const key = `refund:${orderId}:${dto.idempotencyKey || randomUUID()}`;
      const prior = await tx.refundRequest.findUnique({
        where: { idempotencyKey: key },
      });
      if (prior) return prior;
      const pending = await tx.refundRequest.findMany({
        where: {
          orderId,
          status: { in: ["PENDING", "APPROVED", "PROCESSING", "EXECUTED"] },
        },
      });
      const held = await tx.refundAllocation.findMany({
        where: { requestId: { in: pending.map((r) => r.id) } },
      });
      const available = order.payments
        .filter((p) => ["PAID", "REFUNDED"].includes(p.status))
        .map((p) => ({
          payment: p,
          amount:
            p.amount -
            p.refundedAmount -
            held
              .filter((a) => a.paymentId === p.id)
              .reduce((n, a) => n + a.amount, 0n),
        }));
      const quota = available.reduce((n, p) => n + p.amount, 0n);
      const requestedLines: Array<{
        orderItemId: string;
        variantId: string;
        quantity: number;
        allocationId: string | null;
        amount: number;
      }> = [];
      let computedFromItems: number | null = null;
      if (dto.items?.length) {
        const activeItems = await tx.refundItem.findMany({
          where: {
            request: {
              orderId,
              status: {
                in: ["PENDING", "APPROVED", "PROCESSING", "EXECUTED"],
              },
            },
          },
        });
        const returnedByVariant = new Map<string, number>();
        for (const alloc of order.stockAllocations || []) {
          returnedByVariant.set(
            alloc.variantId,
            (returnedByVariant.get(alloc.variantId) || 0) +
              Number(alloc.returnedQuantity || 0),
          );
        }
        let gross = 0;
        const rawLines: Array<{
          orderItemId: string;
          variantId: string;
          quantity: number;
          allocationId: string | null;
          amount: number;
        }> = [];
        for (const reqItem of dto.items) {
          const qty = Number(reqItem.quantity);
          if (!Number.isInteger(qty) || qty <= 0)
            throw new HttpException(
              "Số lượng hoàn theo dòng hàng phải là số nguyên dương",
              HttpStatus.BAD_REQUEST,
            );
          const orderItem = reqItem.orderItemId
            ? order.items.find((it) => it.id === reqItem.orderItemId)
            : reqItem.variantId
              ? order.items.find((it) => it.variantId === reqItem.variantId)
              : null;
          if (!orderItem)
            throw new HttpException(
              "Dòng hàng hoàn không thuộc đơn",
              HttpStatus.BAD_REQUEST,
            );
          const usedRefund = activeItems
            .filter((ri) => ri.orderItemId === orderItem.id)
            .reduce((s, ri) => s + ri.quantity, 0);
          const returned = returnedByVariant.get(orderItem.variantId) || 0;
          const remaining = orderItem.quantity - usedRefund - returned;
          if (qty > remaining)
            throw new HttpException(
              `Số lượng hoàn vượt số còn lại của dòng hàng (còn ${Math.max(0, remaining)})`,
              HttpStatus.BAD_REQUEST,
            );
          let allocationId: string | null = null;
          if (reqItem.allocationId) {
            const alloc = order.stockAllocations.find(
              (a) => a.id === reqItem.allocationId,
            );
            if (!alloc || alloc.variantId !== orderItem.variantId)
              throw new HttpException(
                "Phân bổ kho không khớp dòng hàng hoàn",
                HttpStatus.BAD_REQUEST,
              );
            allocationId = alloc.id;
          }
          const unitPrice = Number(orderItem.price);
          const unitDiscount =
            Number(orderItem.discountAllocated || 0) / orderItem.quantity;
          const unitTax = Number(orderItem.taxAmount || 0) / orderItem.quantity;
          const lineValue = Math.max(
            0,
            Math.round((unitPrice - unitDiscount + unitTax) * qty),
          );
          gross += lineValue;
          rawLines.push({
            orderItemId: orderItem.id,
            variantId: orderItem.variantId,
            quantity: qty,
            allocationId,
            amount: lineValue,
          });
        }
        let target = dto.amount === undefined ? gross : Number(dto.amount);
        if (!Number.isSafeInteger(target) || target <= 0)
          throw new HttpException(
            "Số tiền hoàn phải là số nguyên dương",
            HttpStatus.BAD_REQUEST,
          );
        if (target > gross)
          throw new HttpException(
            "Số tiền hoàn vượt giá trị các dòng hàng đã chọn",
            HttpStatus.BAD_REQUEST,
          );
        computedFromItems = gross;
        // Phân bổ số tiền thực tế theo tỷ lệ largest-remainder để tổng khớp target.
        let allocated = 0;
        const scaled = rawLines.map((l) => {
          const exact = gross > 0 ? (target * l.amount) / gross : 0;
          const floor = Math.floor(exact);
          allocated += floor;
          return { ...l, amount: floor, remainder: exact - floor };
        });
        let left = target - allocated;
        for (const l of [...scaled].sort(
          (a, b) => b.remainder - a.remainder,
        )) {
          if (left <= 0) break;
          l.amount += 1;
          left--;
        }
        requestedLines.push(...scaled.map(({ remainder, ...l }) => l));
      }
      const requested =
        dto.items?.length
          ? dto.amount === undefined
            ? computedFromItems!
            : Number(dto.amount)
          : dto.amount === undefined
            ? Number(quota)
            : dto.amount;
      if (
        !Number.isSafeInteger(requested) ||
        requested <= 0 ||
        BigInt(requested) > quota
      )
        throw new HttpException(
          "Số tiền vượt hạn mức hoàn còn lại",
          HttpStatus.BAD_REQUEST,
        );
      const eligibleProviders = new Set(
        available
          .filter((p) => p.amount > 0n)
          .map((p) => String(p.payment.provider)),
      );
      const channel = !order.userId
        ? "MANUAL"
        : dto.method === "WALLET"
          ? "WALLET"
          : available.filter((p) => p.amount > 0n).length > 1
            ? "MANUAL"
            : eligibleProviders.has("BANK_TRANSFER")
              ? "SEPAY"
              : eligibleProviders.has("VNPAY") &&
                  String(
                    process.env.VNPAY_REFUND_ENABLED || "false",
                  ).toLowerCase() === "true"
                ? "VNPAY"
                : eligibleProviders.has("MOMO") &&
                    String(
                      process.env.MOMO_REFUND_ENABLED || "false",
                    ).toLowerCase() === "true"
                  ? "MOMO"
                  : eligibleProviders.has("WALLET") ||
                      eligibleProviders.has("COD")
                    ? "WALLET"
                    : "MANUAL";
      const request = await tx.refundRequest.create({
        data: {
          orderId,
          amount: BigInt(requested),
          reason: dto.reason.trim(),
          method: dto.method || "MANUAL",
          channel,
          idempotencyKey: key,
          bankInfo: dto.bankInfo,
          requestedBy: userId,
        },
      });
      let remaining = BigInt(requested);
      for (const p of available) {
        const amount = p.amount < remaining ? p.amount : remaining;
        if (amount <= 0n) continue;
        await tx.refundAllocation.create({
          data: { requestId: request.id, paymentId: p.payment.id, amount },
        });
        remaining -= amount;
      }
      if (requestedLines.length) {
        await tx.refundItem.createMany({
          data: requestedLines.map((l) => ({
            requestId: request.id,
            orderItemId: l.orderItemId,
            variantId: l.variantId,
            allocationId: l.allocationId,
            quantity: l.quantity,
            amount: BigInt(l.amount),
          })),
        });
      }
      return request;
    });
  }

  async listRefundRequests(orderId: string) {
    return this.prisma.refundRequest.findMany({
      where: { orderId },
      include: {
        items: {
          include: {
            orderItem: {
              select: { id: true, variantId: true, price: true, quantity: true },
            },
          },
        },
        allocations: true,
      },
      orderBy: { createdAt: "desc" },
    });
  }
  async listAllRefundRequests(query: { status?: string; search?: string } = {}) {
    const where: any = {};
    if (query.status && query.status !== "ALL") where.status = query.status;
    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { order: { code: { contains: q, mode: "insensitive" } } },
        { reason: { contains: q, mode: "insensitive" } },
      ];
    }
    return this.prisma.refundRequest.findMany({
      where,
      include: {
        order: {
          select: {
            id: true,
            code: true,
            status: true,
            total: true,
            user: { select: { id: true, name: true, email: true } },
          },
        },
        items: { include: { orderItem: { select: { id: true, variantId: true, price: true, quantity: true } } } },
        allocations: true,
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
  }


  async reviewRefund(
    requestId: string,
    dto: { action: "approve" | "reject" | "complete"; note?: string },
    adminId?: string,
  ) {
    if (!["approve", "reject", "complete"].includes(dto.action))
      throw new HttpException("Thao tác không hợp lệ", HttpStatus.BAD_REQUEST);
    const initial = await this.prisma.refundRequest.findUnique({
      where: { id: requestId },
    });
    if (!initial) throw new NotFoundException("Không tìm thấy yêu cầu");
    const claim = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${initial.orderId} FOR UPDATE`;
      const r = await tx.refundRequest.findUniqueOrThrow({
        where: { id: requestId },
      });
      if (r.status === "COMPLETED" && dto.action === "complete") return r;
      if (dto.action !== "complete") {
        if (r.status !== "PENDING")
          throw new HttpException(
            "Yêu cầu không còn chờ duyệt",
            HttpStatus.CONFLICT,
          );
        return tx.refundRequest.update({
          where: { id: requestId },
          data: {
            status: dto.action === "approve" ? "APPROVED" : "REJECTED",
            reviewedBy: adminId,
            reviewedNote: dto.note,
          },
        });
      }
      if (r.status === "EXECUTED") return r;
      const allocated = await tx.refundAllocation.aggregate({
        where: { requestId },
        _sum: { amount: true },
      });
      if (allocated._sum.amount !== r.amount)
        throw new HttpException(
          "Yêu cầu cũ chưa phân bổ khoản thanh toán. Cần đối soát trước khi chi tiền.",
          HttpStatus.CONFLICT,
        );
      if (
        r.status !== "APPROVED" &&
        !(
          r.status === "PROCESSING" &&
          r.processingAt &&
          r.processingAt.getTime() < Date.now() - 300_000
        )
      )
        throw new HttpException(
          "Yêu cầu chưa duyệt hoặc đang được xử lý. Hãy kiểm tra lại sau.",
          HttpStatus.CONFLICT,
        );
      if (r.channel === "MANUAL" && !dto.note?.trim())
        throw new HttpException(
          "Cần mã giao dịch/chứng từ đã hoàn thủ công trong ghi chú",
          HttpStatus.BAD_REQUEST,
        );
      const processing = await tx.refundRequest.update({
        where: { id: requestId },
        data: {
          status: "PROCESSING",
          processingAt: new Date(),
          reviewedBy: adminId,
          reviewedNote: dto.note || r.reviewedNote,
        },
      });
      return { ...processing, resumed: r.status === "PROCESSING" };
    });
    if (dto.action !== "complete" || claim.status === "COMPLETED") return claim;
    if (claim.status !== "EXECUTED") {
      if (!this.refundRouter)
        throw new HttpException(
          "Kênh hoàn tiền chưa khả dụng",
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      const order = await this.prisma.order.findUniqueOrThrow({
        where: { id: claim.orderId },
        include: { payments: true },
      });
      // Provider keys are stable across retries, including a crash after the external transfer.
      const result = await this.refundRouter.processRefund(claim, order);
      if (result.status !== "COMPLETED") {
        await this.prisma.refundRequest.updateMany({
          where: {
            id: requestId,
            status: "PROCESSING",
            processingAt: claim.processingAt,
          },
          data: {
            status:
              result.status === "PROCESSING"
                ? "PROCESSING"
                : result.status === "FAILED"
                  ? "FAILED"
                  : "APPROVED",
            channel: result.needsManualFallback ? "MANUAL" : result.channel,
            failureReason: result.failureReason,
            externalRefundId: result.externalRefundId,
            rawResponse: result.rawResponse,
          },
        });
        return this.prisma.refundRequest.findUniqueOrThrow({
          where: { id: requestId },
        });
      }
      const executed = await this.prisma.refundRequest.updateMany({
        where: {
          id: requestId,
          status: "PROCESSING",
          processingAt: claim.processingAt,
        },
        data: {
          status: "EXECUTED",
          executedAt: new Date(),
          externalRefundId: result.externalRefundId,
          rawResponse: result.rawResponse,
        },
      });
      if (executed.count !== 1)
        return this.prisma.refundRequest.findUniqueOrThrow({
          where: { id: requestId },
        });
    }
    // Money execution is durable before accounting. EXECUTED can be resumed without paying again.
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${claim.orderId} FOR UPDATE`;
      const request = await tx.refundRequest.findUniqueOrThrow({
        where: { id: requestId },
      });
      if (request.status === "COMPLETED") return request;
      if (request.status !== "EXECUTED")
        throw new HttpException(
          "Chưa có kết quả hoàn tiền",
          HttpStatus.CONFLICT,
        );
      const allocations = await tx.refundAllocation.findMany({
        where: { requestId },
      });
      if (
        !allocations.length ||
        allocations.reduce((n, a) => n + a.amount, 0n) !== request.amount
      )
        throw new HttpException(
          "Yêu cầu cũ chưa được phân bổ vào khoản thanh toán. Cần đối soát trước.",
          HttpStatus.CONFLICT,
        );
      for (const a of allocations) {
        const payment = await tx.payment.findUniqueOrThrow({
          where: { id: a.paymentId },
        });
        const refundedAmount = payment.refundedAmount + a.amount;
        if (refundedAmount > payment.amount)
          throw new HttpException(
            "Số tiền hoàn vượt khoản đã thu",
            HttpStatus.CONFLICT,
          );
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            refundedAmount,
            status: refundedAmount === payment.amount ? "REFUNDED" : "PAID",
          },
        });
      }
      const order = await tx.order.findUniqueOrThrow({
        where: { id: claim.orderId },
        include: { payments: true },
      });
      const fullyRefunded = order.payments
        .filter((p) => ["PAID", "REFUNDED"].includes(p.status))
        .every((p) => p.refundedAmount === p.amount);
      // Partial refunds/returns revoke points proportionally to value reversed.
      await this.loyaltyService?.revokeOrderPoints(order.id, tx, {
        full: false,
        idempotencyKey: `order-refund-points-${requestId}`,
      });
      if (fullyRefunded) await this.voucherService?.release(order.id, tx);
      // A canceled/failed order remains canceled/failed. Inventory is unaffected by refunds.
      const next =
        fullyRefunded && ["DELIVERED", "COMPLETED"].includes(order.status)
          ? OrderStatus.REFUNDED
          : order.status;
      if (next !== order.status)
        await tx.order.update({
          where: { id: order.id },
          data: { status: next },
        });
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          fromStatus: order.status,
          toStatus: next,
          changedBy: adminId,
          reason: `Đã hoàn ${request.amount}đ (${request.id})`,
        },
      });
      return tx.refundRequest.update({
        where: { id: requestId },
        data: { status: "COMPLETED", failureReason: null },
      });
    });
  }

  async allocateLegacyOrder(orderId: string, warehouseId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: { items: { include: { variant: true } } },
      });
      if (
        !(PRE_FULFILLMENT_STATUSES as readonly OrderStatus[]).includes(
          order.status,
        )
      )
        throw new HttpException(
          "Chỉ phân bổ đơn chưa xuất",
          HttpStatus.BAD_REQUEST,
        );
      const warehouse = await tx.warehouse.findUniqueOrThrow({
        where: { id: warehouseId },
      });
      if (
        !warehouse.isActive ||
        !warehouse.ghnDistrictId ||
        !warehouse.ghnShopId
      )
        throw new HttpException(
          "Kho chưa cấu hình vận chuyển",
          HttpStatus.BAD_REQUEST,
        );
      if (await tx.orderStockAllocation.count({ where: { orderId } }))
        throw new HttpException("Đơn đã phân bổ kho", HttpStatus.CONFLICT);
      const parcel = this.shippingService.buildParcel(order.items);
      await this.orderStock.reserve(
        tx,
        orderId,
        warehouseId,
        order.items,
        true,
      );
      await tx.order.update({
        where: { id: orderId },
        data: {
          shippingMetadata: {
            ...((order.shippingMetadata as any) || {}),
            parcel,
            warehouseId,
            fromDistrictId: warehouse.ghnDistrictId,
            shopId: warehouse.ghnShopId,
          },
        },
      });
      return tx.orderStockAllocation.findMany({ where: { orderId } });
    });
  }

  async receiveReturn(orderId: string, dto: any, actorId: string) {
    if (
      !dto.note?.trim() ||
      !dto.idempotencyKey ||
      !["SELLABLE", "DAMAGED"].includes(dto.disposition)
    )
      throw new HttpException(
        "Cần kết quả QC, ghi chú và khóa nhận trả",
        HttpStatus.BAD_REQUEST,
      );
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const receipt = await this.orderStock.receiveReturn(
        tx,
        orderId,
        dto,
        actorId,
      );
      await this.loyaltyService?.revokeOrderPoints(orderId, tx, {
        full: false,
        idempotencyKey: `order-return-points-${receipt.id}`,
      });
      return receipt;
    });
  }

  // Update payment method
  async updatePaymentMethod(
    orderId: string,
    newPaymentMethod: string,
    userId?: string,
  ): Promise<OrderResponseDto> {
    if (!["COD", "VNPAY", "MOMO", "BANK_TRANSFER"].includes(newPaymentMethod))
      throw new HttpException(
        "Phương thức thanh toán không hợp lệ",
        HttpStatus.BAD_REQUEST,
      );
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { payments: true },
      });
      if (!order) throw new NotFoundException("Không tìm thấy đơn");
      if (!userId || order.userId !== userId)
        throw new HttpException("Không có quyền sửa đơn", HttpStatus.FORBIDDEN);
      if (!["PENDING", "CONFIRMED"].includes(order.status))
        throw new HttpException(
          "Đơn không còn cho phép đổi thanh toán",
          HttpStatus.BAD_REQUEST,
        );
      const unpaid = order.payments.filter(
        (p) =>
          p.provider !== "WALLET" && ["PENDING", "FAILED"].includes(p.status),
      );
      if (unpaid.length !== 1)
        throw new HttpException(
          "Không có một khoản chưa thanh toán phù hợp",
          HttpStatus.BAD_REQUEST,
        );
      await tx.payment.update({
        where: { id: unpaid[0].id },
        data: {
          provider: newPaymentMethod as any,
          status: "PENDING",
          raw: undefined,
        },
      });
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: order.status,
          toStatus: order.status,
          changedBy: userId,
          reason: `Đổi khoản chưa thu ${unpaid[0].provider} → ${newPaymentMethod}`,
        },
      });
    });
    return this.getOrderById(orderId);
  }

  /** Hủy một kiện hàng (một kho) của đơn nhiều kho trước khi giao. */
  async cancelShipment(
    orderId: string,
    shipmentId: string,
    adminId?: string,
  ): Promise<OrderResponseDto> {
    const initial = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        shipments: { orderBy: { sequence: "asc" } },
        items: true,
        payments: true,
      },
    });
    if (!initial) throw new NotFoundException("Không tìm thấy đơn hàng");
    if (
      !["PENDING", "PAID", "CONFIRMED", "PROCESSING", "SHIPPING"].includes(
        String(initial.status),
      )
    )
      throw new HttpException(
        "Chỉ hủy kiện trước khi kiện giao thành công",
        HttpStatus.BAD_REQUEST,
      );
    const target = initial.shipments.find((s) => s.id === shipmentId);
    if (!target) throw new NotFoundException("Không tìm thấy kiện hàng");
    const targetStatus = String(target.shippingStatus || "").toLowerCase();
    if (["cancelled", "cancel"].includes(targetStatus))
      throw new HttpException("Kiện đã hủy", HttpStatus.BAD_REQUEST);
    if (["delivered", "shipped"].includes(targetStatus))
      throw new HttpException(
        "Kiện đã giao/xuất kho, không thể hủy",
        HttpStatus.BAD_REQUEST,
      );
    const activeOthers = initial.shipments.filter(
      (s) =>
        s.id !== shipmentId &&
        !["cancelled", "cancel"].includes(
          String(s.shippingStatus || "").toLowerCase(),
        ),
    );
    if (!activeOthers.length)
      throw new HttpException(
        "Không thể hủy kiện cuối cùng; hãy hủy toàn bộ đơn hàng.",
        HttpStatus.BAD_REQUEST,
      );
    if (target.shippingOrderCode) {
      await this.shippingService.cancelGhnOrder([target.shippingOrderCode]);
    }
    await this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          shipments: { orderBy: { sequence: "asc" } },
          items: true,
          payments: true,
        },
      });
      if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
      if (
        !["PENDING", "PAID", "CONFIRMED", "PROCESSING", "SHIPPING"].includes(
          String(order.status),
        )
      )
        throw new HttpException(
          "Đơn vừa đổi trạng thái, không thể hủy kiện",
          HttpStatus.CONFLICT,
        );
      const shipment = order.shipments.find((s: any) => s.id === shipmentId);
      const cancelledStatuses = ["cancelled", "cancel"];
      if (
        !shipment ||
        cancelledStatuses.includes(
          String(shipment.shippingStatus || "").toLowerCase(),
        )
      )
        throw new HttpException("Kiện đã được hủy trước đó", HttpStatus.CONFLICT);
      const activeAfter = order.shipments.filter(
        (s: any) =>
          s.id !== shipmentId &&
          !cancelledStatuses.includes(
            String(s.shippingStatus || "").toLowerCase(),
          ),
      );
      if (!activeAfter.length)
        throw new HttpException(
          "Không thể hủy kiện cuối cùng; hãy hủy toàn bộ đơn hàng.",
          HttpStatus.CONFLICT,
        );

      // Release reserved stock (pre-fulfillment) hoặc nhập lại kho hàng đã
      // xuất nhưng carrier chưa giao (hủy kiện khi đơn đang SHIPPING).
      const allocations = await tx.orderStockAllocation.findMany({
        where: { orderId, warehouseId: shipment.warehouseId },
      });
      for (const alloc of allocations) {
        if (alloc.status === "RESERVED") {
          const wh = await tx.$executeRaw`UPDATE "WarehouseInventory" SET "reservedQuantity" = "reservedQuantity" - ${alloc.quantity}, "updatedAt" = NOW() WHERE "warehouseId" = ${alloc.warehouseId} AND "variantId" = ${alloc.variantId} AND "reservedQuantity" >= ${alloc.quantity}`;
          const vr = await tx.$executeRaw`UPDATE "Variant" SET "reservedQuantity" = "reservedQuantity" - ${alloc.quantity}, "updatedAt" = NOW() WHERE "id" = ${alloc.variantId} AND "reservedQuantity" >= ${alloc.quantity}`;
          if (Number(wh) !== 1 || Number(vr) !== 1)
            throw new HttpException(
              "Tồn giữ của kiện không khớp, cần đối soát kho",
              HttpStatus.CONFLICT,
            );
          await tx.orderStockAllocation.update({
            where: { id: alloc.id },
            data: { status: "RELEASED" },
          });
        } else if (alloc.status === "SHIPPED") {
          const qty = alloc.quantity - Number(alloc.returnedQuantity || 0);
          if (qty <= 0) continue;
          const soldSerials = await tx.serialNumber.findMany({
            where: {
              orderId,
              variantId: alloc.variantId,
              status: "SOLD",
            },
            select: { serial: true },
            take: qty,
          });
          await this.orderStock.receiveReturn(
            tx,
            orderId,
            {
              allocationId: alloc.id,
              quantity: qty,
              disposition: "SELLABLE",
              serials: soldSerials.map((s: any) => s.serial),
              note: `Hủy kiện #${shipment.sequence} khi đơn đang giao`,
              idempotencyKey: `cancel-shipment-stock:${shipmentId}:${alloc.id}`,
            },
            adminId || "SYSTEM",
          );
        } else if (alloc.status !== "RELEASED") {
          throw new HttpException(
            "Phân bổ kho ở trạng thái không thể hủy kiện",
            HttpStatus.CONFLICT,
          );
        }
      }

      const shipItems = Array.isArray(shipment.items)
        ? (shipment.items as Array<{ variantId: string; quantity: number }>)
        : [];
      const cancelQty = new Map<string, number>();
      for (const si of shipItems) {
        cancelQty.set(
          si.variantId,
          (cancelQty.get(si.variantId) || 0) + Number(si.quantity || 0),
        );
      }
      const oldSubtotal = order.items.reduce(
        (s: number, i: any) => s + Number(i.price) * i.quantity,
        0,
      );
      const oldItemDiscount = order.items.reduce(
        (s: number, i: any) => s + Number(i.discountAllocated || 0),
        0,
      );
      const shippingDiscount = Math.max(
        0,
        Number(order.discountAmount || 0) - oldItemDiscount,
      );
      const remainingSpecs: Array<{
        id: string;
        variantId: string;
        quantity: number;
        unitPrice: number;
        taxRatePercent: number;
      }> = [];
      const flashReleases: Array<{
        flashSaleItemId: string;
        quantity: number;
      }> = [];
      for (const oi of order.items) {
        const removed = cancelQty.get(oi.variantId) || 0;
        if (removed > oi.quantity)
          throw new HttpException(
            "Số lượng hủy vượt số lượng dòng hàng",
            HttpStatus.CONFLICT,
          );
        const keep = oi.quantity - removed;
        if (removed > 0 && oi.flashSaleItemId) {
          flashReleases.push({
            flashSaleItemId: oi.flashSaleItemId,
            quantity: removed,
          });
        }
        if (keep <= 0) {
          await tx.orderItem.delete({ where: { id: oi.id } });
        } else {
          remainingSpecs.push({
            id: oi.id,
            variantId: oi.variantId,
            quantity: keep,
            unitPrice: Number(oi.price),
            taxRatePercent: Number(oi.taxRate || 0),
          });
        }
      }
      if (!remainingSpecs.length)
        throw new HttpException(
          "Không thể hủy kiện cuối cùng; hãy hủy toàn bộ đơn hàng.",
          HttpStatus.CONFLICT,
        );
      if (flashReleases.length)
        await releaseFlashSaleQuota(tx, flashReleases);
      const newSubtotal = remainingSpecs.reduce(
        (s, i) => s + i.unitPrice * i.quantity,
        0,
      );
      const newItemDiscount =
        oldSubtotal > 0
          ? Math.min(
              newSubtotal,
              Math.round((oldItemDiscount * newSubtotal) / oldSubtotal),
            )
          : 0;
      const wasActiveCount = order.shipments.filter(
        (s: any) =>
          !["cancelled", "cancel"].includes(
            String(s.shippingStatus || "").toLowerCase(),
          ),
      ).length;
      const manualQuote = (order.shippingMetadata as any)?.manualQuote;
      const newShipping = manualQuote
        ? Math.round(
            (Number(order.shippingFee || 0) * activeAfter.length) /
              Math.max(1, wasActiveCount),
          )
        : activeAfter.reduce((s: number, x: any) => s + Number(x.fee || 0), 0);
      const newShippingDiscount = Math.min(shippingDiscount, newShipping);
      const priced = priceOrderLines(
        remainingSpecs.map((i) => ({
          variantId: i.variantId,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          taxRatePercent: i.taxRatePercent,
        })),
        newItemDiscount,
      );
      const newDiscount = newItemDiscount + newShippingDiscount;
      const newTotal = Math.max(
        0,
        newSubtotal -
          newItemDiscount +
          priced.taxTotal +
          newShipping -
          newShippingDiscount,
      );
      for (let i = 0; i < remainingSpecs.length; i++) {
        const line = priced.lines[i];
        await tx.orderItem.update({
          where: { id: remainingSpecs[i].id },
          data: {
            quantity: line.quantity,
            taxAmount: BigInt(line.taxAmount),
            discountAllocated: BigInt(line.discountAllocated),
          },
        });
      }
      const meta: any = shipment.metadata || {};
      await tx.orderShipment.update({
        where: { id: shipmentId },
        data: {
          shippingOrderCode: null,
          shippingStatus: "CANCELLED",
          codAmount: 0n,
          codSettledAmount: 0n,
          metadata: {
            ...meta,
            cancelledCodes: [
              ...(Array.isArray(meta.cancelledCodes)
                ? meta.cancelledCodes
                : []),
              ...(shipment.shippingOrderCode
                ? [shipment.shippingOrderCode]
                : []),
            ],
          },
        },
      });
      const oldMeta: any = (order.shippingMetadata as any) || {};
      await tx.order.update({
        where: { id: orderId },
        data: {
          total: BigInt(newTotal),
          discountAmount: BigInt(newDiscount),
          vatAmount: BigInt(priced.taxTotal),
          shippingFee: BigInt(newShipping),
          shippingFeeReal: BigInt(
            activeAfter.reduce((s: number, x: any) => s + Number(x.fee || 0), 0),
          ),
          shippingOrderCode:
            activeAfter.length === 1
              ? activeAfter[0].shippingOrderCode || null
              : null,
          shippingMetadata: {
            ...oldMeta,
            shipments: (Array.isArray(oldMeta.shipments)
              ? oldMeta.shipments
              : []
            ).map((s: any) =>
              s.sequence === shipment.sequence
                ? { ...s, fee: 0, parcel: null, cancelled: true }
                : s,
            ),
          } as any,
        },
      });

      const paidNet = order.payments
        .filter((p: any) => ["PAID", "REFUNDED"].includes(String(p.status)))
        .reduce(
          (s: number, p: any) =>
            s + Number(p.amount) - Number(p.refundedAmount || 0),
          0,
        );
      const pending = order.payments.filter((p: any) =>
        ["PENDING", "FAILED"].includes(String(p.status)),
      );
      const outstanding = Math.max(0, newTotal - paidNet);
      if (pending.length) {
        if (outstanding <= 0) {
          await tx.payment.update({
            where: { id: pending[0].id },
            data: { status: "FAILED", amount: 0n },
          });
        } else {
          await tx.payment.update({
            where: { id: pending[0].id },
            data: { status: "PENDING", amount: BigInt(outstanding) },
          });
        }
        for (const other of pending.slice(1)) {
          await tx.payment.update({
            where: { id: other.id },
            data: { status: "FAILED", amount: 0n },
          });
        }
      }
      if (paidNet > newTotal) {
        const excess = Math.round(paidNet - newTotal);
        const key = `cancel-shipment:${shipmentId}`;
        const existingReq = await tx.refundRequest.findUnique({
          where: { idempotencyKey: key },
        });
        if (!existingReq && excess > 0) {
          const available = order.payments
            .filter((p: any) =>
              ["PAID", "REFUNDED"].includes(String(p.status)),
            )
            .map((p: any) => ({
              p,
              avail: Number(p.amount) - Number(p.refundedAmount || 0),
            }))
            .filter((x: any) => x.avail > 0);
          const providers = new Set(
            available.map((x: any) => String(x.p.provider)),
          );
          const channel =
            providers.size > 1
              ? "MANUAL"
              : providers.has("BANK_TRANSFER")
                ? "SEPAY"
                : providers.has("VNPAY") &&
                    String(process.env.VNPAY_REFUND_ENABLED || "false") ===
                      "true"
                  ? "VNPAY"
                  : providers.has("MOMO") &&
                      String(process.env.MOMO_REFUND_ENABLED || "false") ===
                        "true"
                    ? "MOMO"
                    : providers.has("WALLET") || providers.has("COD")
                      ? "WALLET"
                      : "MANUAL";
          const req = await tx.refundRequest.create({
            data: {
              orderId,
              amount: BigInt(excess),
              reason: `Hủy kiện #${shipment.sequence} - hoàn phần thanh toán vượt`,
              method: channel === "WALLET" ? "WALLET" : "ORIGINAL_GATEWAY",
              channel,
              idempotencyKey: key,
              requestedBy: adminId || null,
            },
          });
          let remaining = BigInt(excess);
          for (const x of available) {
            if (remaining <= 0n) break;
            const amt =
              BigInt(x.avail) < remaining ? BigInt(x.avail) : remaining;
            await tx.refundAllocation.create({
              data: { requestId: req.id, paymentId: x.p.id, amount: amt },
            });
            remaining -= amt;
          }
        }
      }
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: order.status,
          toStatus: order.status,
          changedBy: adminId || null,
          reason: `Hủy kiện #${shipment.sequence} (${shipment.warehouseId})`,
        },
      });
    });
    return this.getOrderById(orderId);
  }

  async cancelOrder(
    orderId: string,
    userId?: string,
  ): Promise<OrderResponseDto> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: true,
        payments: true,
        shipments: { orderBy: { sequence: "asc" } },
      },
    });

    if (!order) {
      throw new NotFoundException("Không tìm thấy đơn hàng");
    }

    // Check if user owns this order
    if (userId && order.userId !== userId) {
      throw new HttpException(
        { success: false, message: "Bạn không có quyền hủy đơn hàng này" },
        HttpStatus.FORBIDDEN,
      );
    }

    // Check if order can be cancelled
    if (order.status === OrderStatus.CANCELED) {
      throw new HttpException(
        { success: false, message: "Đơn hàng đã bị hủy trước đó" },
        HttpStatus.BAD_REQUEST,
      );
    }

    // Đơn FAILED đã xả reservation ở bước vào FAILED — hủy nữa sẽ làm
    // reservedQuantity bị âm. Đơn đã xuất kho thì không hủy tay.
    if (
      !(PRE_FULFILLMENT_STATUSES as readonly OrderStatus[]).includes(
        order.status,
      )
    ) {
      throw new HttpException(
        {
          success: false,
          message: `Không thể hủy đơn hàng ở trạng thái "${getStatusLabel(order.status)}". Vui lòng liên hệ hỗ trợ.`,
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!canUserCancel(order.status)) {
      throw new HttpException(
        {
          success: false,
          message: `Không thể hủy đơn hàng ở trạng thái "${getStatusLabel(order.status)}". Vui lòng liên hệ hỗ trợ.`,
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    // Hủy vận đơn GHN đã tạo (nếu có) trước khi hủy đơn để shipper không
    // đến lấy hàng của đơn đã hủy. Best-effort: lỗi GHN không chặn hủy đơn.
    const waybillCodes = (order.shipments || [])
      .filter(
        (s: any) =>
          s.shippingOrderCode &&
          !["CANCELLED", "cancel", "cancelled"].includes(
            String(s.shippingStatus || ""),
          ),
      )
      .map((s: any) => s.shippingOrderCode as string);
    if (!waybillCodes.length && order.shippingOrderCode) {
      waybillCodes.push(order.shippingOrderCode);
    }
    if (waybillCodes.length > 0) {
      await this.shippingService
        .cancelGhnOrder(waybillCodes)
        .catch((e: any) =>
          this.logger.warn(
            `Không hủy được vận đơn GHN ${waybillCodes.join(", ")} cho đơn ${order.code}: ${e?.message}`,
          ),
        );
    }

    // Cancel order and restore stock
    const cancelledOrder = await this.prisma.$transaction(async (tx) => {
      // Optimistic locking: chỉ hủy khi trạng thái chưa bị đổi bởi luồng
      // khác (vd webhook thanh toán vừa đánh PAID) kể từ lúc đọc order.
      const locked = await tx.order.updateMany({
        where: { id: orderId, status: order.status },
        data: {
          status: OrderStatus.CANCELED,
        },
      });
      if (locked.count !== 1) {
        throw new HttpException(
          {
            success: false,
            message:
              "Đơn hàng vừa thay đổi trạng thái, vui lòng tải lại và thử lại",
          },
          HttpStatus.CONFLICT,
        );
      }
      const updated = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: {
          items: {
            include: {
              variant: {
                include: {
                  product: true,
                },
              },
            },
          },
          payments: true,
        },
      });

      // Đơn hủy tay luôn ở trạng thái chưa xuất kho (canUserCancel):
      // chỉ xả hàng đang giữ, On Hand giữ nguyên.
      await this.orderStock.release(tx, orderId, order.items);
      await releaseFlashSaleQuota(tx, order.items);

      // Nhả serial đã gán cho đơn về lại kho
      await this.releaseOrderSerials(tx, orderId);

      // Hoàn voucher đã dùng cho đơn (nếu có) để khách đặt lại được
      await this.voucherService?.release(orderId, tx);
      // Thu hồi điểm đã cộng (nếu có) để tránh farm điểm bằng đơn ví rồi hủy.
      await this.loyaltyService?.revokeOrderPoints(orderId, tx);

      // Create status history
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: order.status,
          toStatus: OrderStatus.CANCELED,
          changedBy: userId || null,
          reason: "Người dùng hủy đơn hàng",
        },
      });

      // Update payment status — chỉ đánh dấu FAILED cho các khoản chưa thanh toán (PENDING).
      // Các khoản đã PAID (online) giữ nguyên PAID để admin làm lệnh hoàn tiền sau.
      await tx.payment.updateMany({
        where: { orderId: orderId, status: PaymentStatus.PENDING },
        data: {
          status: PaymentStatus.FAILED,
        },
      });

      // Đồng bộ trạng thái kiện: mọi kiện chưa giao đều bị hủy theo đơn.
      await tx.orderShipment.updateMany({
        where: {
          orderId,
          shippingStatus: {
            notIn: ["CANCELLED", "cancel", "cancelled", "delivered"],
          },
        },
        data: { shippingStatus: "CANCELLED" },
      });
      // Tự hoàn ví ngay (ORDER_CANCEL_REFUND) nếu đơn đã trừ ví
      const walletPaid = ((updated as any).payments || []).filter(
        (p: any) =>
          String(p.provider) === "WALLET" && String(p.status) === "PAID",
      );
      if (
        walletPaid.length > 0 &&
        this.walletService &&
        (updated as any).userId
      ) {
        for (const wp of walletPaid) {
          const wAmt = Number(wp.amount || 0) - Number(wp.refundedAmount || 0);
          if (wAmt > 0) {
            await tx.payment.update({
              where: { id: wp.id },
              data: { refundedAmount: wp.amount },
            });
            await (this.walletService as any).credit(
              (updated as any).userId,
              wAmt,
              `cancel-${orderId}-${wp.id}`.slice(0, 100),
              "ORDER_CANCEL_REFUND",
              `Hủy đơn ${(updated as any).code}: hoàn ${wAmt}₫ về ví`,
              orderId,
              tx,
            );
          }
        }
        await tx.payment.updateMany({
          where: {
            orderId,
            provider: "WALLET" as any,
            status: PaymentStatus.PAID,
          },
          data: { status: PaymentStatus.REFUNDED },
        });
      }

      return updated;
    });

    // Log cancellation
    if (userId) {
      await this.auditLogService.log(
        AuditAction.ORDER_CANCEL,
        AuditEntity.ORDER,
        userId,
        orderId,
        { code: order.code },
      );
    }

    // Đơn hủy cũng phải có dòng trên timeline vận chuyển.
    await (this.prisma as any).shipmentEvent
      .create({
        data: {
          orderId,
          status: "canceled",
          kind: "TRACKING",
          message: "Đơn hàng đã hủy",
          createdBy: userId || null,
        },
      })
      .catch((e: any) =>
        this.logger?.warn?.(`Không ghi được event hủy đơn: ${e?.message}`),
      );

    return this.formatOrderResponse(cancelledOrder);
  }

  // Get all orders (admin)
  async getAllOrders(
    page: number = 1,
    limit: number = 20,
  ): Promise<{
    orders: OrderResponseDto[];
    total: number;
    totalPages: number;
  }> {
    const skip = (page - 1) * limit;

    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        skip,
        take: limit,
        include: {
          items: {
            include: {
              variant: {
                include: {
                  product: true,
                },
              },
            },
          },
          payments: true,
          user: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
          assignedShipper: {
            select: {
              id: true,
              name: true,
              avatarUrl: true,
              shipperProfile: true,
            },
          },
        },
        orderBy: {
          createdAt: "desc",
        },
      }),
      this.prisma.order.count(),
    ]);

    return {
      orders: orders.map((order) => this.formatOrderResponse(order)),
      total,
      totalPages: Math.ceil(total / limit),
    };
  }

  // Format order response
  private formatOrderResponse(order: any): OrderResponseDto {
    return {
      id: order.id,
      code: order.code,
      userId: order.userId,
      status: order.status,
      total: formatPrice(order.total),
      discountAmount: formatPrice(order.discountAmount || 0n),
      voucherCode: order.voucherCode || null,
      vatAmount: formatPrice(order.vatAmount),
      shippingFee: formatPrice(order.shippingFee),
      shippingCarrier: order.shippingCarrier ?? null,
      shippingOrderCode: order.shippingOrderCode ?? null,
      shippingStatus: order.shippingStatus ?? null,
      expectedDeliveryDate: order.expectedDeliveryDate ?? null,
      shippingFeeReal:
        order.shippingFeeReal == null
          ? null
          : formatPrice(order.shippingFeeReal),
      shippingAddress: order.shippingAddress,
      billingAddress: order.billingAddress,
      shippingMetadata: order.shippingMetadata || null,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      user: order.user || null,
      assignedShipperId: order.assignedShipperId || null,
      assignedShipper:
        this.shippersService?.toPublicShipper(order.assignedShipper) || null,
      shipments:
        (order.shipments || []).map((sh: any) => ({
          ...sh,
          fee: formatPrice(sh.fee || 0n),
        })) || [],
      items:
        order.items?.map((item: any) => ({
          id: item.id,
          variantId: item.variantId,
          price: formatPrice(item.price),
          quantity: item.quantity,
          flashSaleItemId: item.flashSaleItemId || null,
          taxRate: Number(item.taxRate || 0),
          taxAmount: formatPrice(item.taxAmount || 0n),
          discountAllocated: formatPrice(item.discountAllocated || 0n),
          variant: item.variant
            ? {
                ...item.variant,
                price: formatPrice(item.variant.price),
                // salePrice cũng là BigInt: giữ null thay vì ép về 0.
                salePrice:
                  item.variant.salePrice == null
                    ? null
                    : formatPrice(item.variant.salePrice),
              }
            : null,
        })) || [],
      payments:
        order.payments?.map((payment: any) => ({
          ...payment,
          amount: formatPrice(payment.amount),
        })) || [],
    };
  }
}
