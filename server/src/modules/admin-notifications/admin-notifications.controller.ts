import { Controller, Get, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "src/guards/jwt-auth.guard";
import { AdminGuard } from "src/guards/admin.guard";
import { PrismaService } from "src/prismaClient/prisma.service";

@Controller("admin/notifications")
@UseGuards(JwtAuthGuard, AdminGuard)
export class AdminNotificationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list() {
    const [
      pendingOrders,
      receiptReview,
      webhookFailed,
      quotePending,
      exchangeRequested,
      refundPending,
      lowStockRows,
      codUnsettledRows,
    ] = await Promise.all([
      this.prisma.order.count({ where: { status: "PENDING" as any } }),
      this.prisma.paymentReceipt.count({ where: { status: "REVIEW" } }),
      this.prisma.webhookInbox.count({ where: { status: "FAILED" } }),
      this.prisma.manualShippingQuote.count({ where: { status: "PENDING" } }),
      this.prisma.exchangeRequest.count({ where: { status: "REQUESTED" } }),
      this.prisma.refundRequest.count({
        where: {
          status: { in: ["PENDING", "APPROVED", "PROCESSING", "EXECUTED", "FAILED"] },
        },
      }),
      this.prisma.$queryRawUnsafe<
        Array<{ count: number }>
      >('SELECT COUNT(*)::int AS count FROM "WarehouseInventory" WHERE quantity - "reservedQuantity" <= GREATEST("minQuantity", 5) AND quantity > 0'),
      this.prisma.$queryRawUnsafe<Array<{ count: number }>>(
        'SELECT COUNT(*)::int AS count FROM "OrderShipment" WHERE "shippingStatus" = \'delivered\' AND "codAmount" > "codSettledAmount"',
      ),
    ]);
    const lowStock = Number(lowStockRows?.[0]?.count || 0);
    const codUnsettled = Number(codUnsettledRows?.[0]?.count || 0);
    const items = [
      {
        id: "pending-orders",
        type: "ORDER",
        severity: "WARNING",
        title: "Đơn chờ xử lý",
        message: `${pendingOrders} đơn đang ở trạng thái PENDING`,
        count: pendingOrders,
        link: "/admin/orders?status=PENDING",
      },
      {
        id: "payment-review",
        type: "PAYMENT",
        severity: "DANGER",
        title: "Giao dịch chờ đối soát",
        message: `${receiptReview} giao dịch cần kiểm tra thủ công`,
        count: receiptReview,
        link: "/admin/reconciliation",
      },
      {
        id: "webhook-failed",
        type: "WEBHOOK",
        severity: "DANGER",
        title: "Webhook lỗi",
        message: `${webhookFailed} webhook xử lý thất bại`,
        count: webhookFailed,
        link: "/admin/reconciliation",
      },
      {
        id: "quote-pending",
        type: "SHIPPING",
        severity: "WARNING",
        title: "Báo giá vận chuyển chờ duyệt",
        message: `${quotePending} yêu cầu báo giá thủ công`,
        count: quotePending,
        link: "/admin/shipping-quotes",
      },
      {
        id: "exchange-requested",
        type: "EXCHANGE",
        severity: "WARNING",
        title: "Yêu cầu đổi hàng",
        message: `${exchangeRequested} yêu cầu đang chờ duyệt`,
        count: exchangeRequested,
        link: "/admin/exchanges",
      },
      {
        id: "refund-pending",
        type: "REFUND",
        severity: "WARNING",
        title: "Hoàn tiền chờ xử lý",
        message: `${refundPending} yêu cầu hoàn tiền chưa hoàn tất`,
        count: refundPending,
        link: "/admin/refunds",
      },
      {
        id: "low-stock",
        type: "INVENTORY",
        severity: "WARNING",
        title: "Tồn kho thấp",
        message: `${lowStock} dòng tồn kho dưới ngưỡng tối thiểu`,
        count: lowStock,
        link: "/admin/inventory/stock",
      },
      {
        id: "cod-unsettled",
        type: "COD",
        severity: "INFO",
        title: "COD chưa đối soát",
        message: `${codUnsettled} kiện đã giao chưa nhận tiền COD`,
        count: codUnsettled,
        link: "/admin/reconciliation",
      },
    ].filter((x) => x.count > 0);
    return {
      success: true,
      total: items.reduce((s, x) => s + x.count, 0),
      items,
      generatedAt: new Date().toISOString(),
    };
  }
}
