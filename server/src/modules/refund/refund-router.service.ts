import { Injectable, Logger, Optional } from "@nestjs/common";
import { PrismaService } from "src/prismaClient/prisma.service";
import { WalletRefundProvider } from "./providers/wallet-refund.provider";
import { SepayRefundProvider } from "./providers/sepay-refund.provider";
import { ManualRefundProvider } from "./providers/manual-refund.provider";
import { VnpayRefundProvider } from "./providers/vnpay-refund.provider";
import { MomoRefundProvider } from "./providers/momo-refund.provider";
import {
  RefundChannel,
  RefundResult,
} from "./interfaces/refund-provider.interface";

/**
 * Quy tắc định tuyến:
 * - Guest (order.userId null) -> MANUAL (không có ví).
 * - method/channel WALLET (khách chọn hoàn vào ví) + có userId -> WALLET.
 * - COD có userId -> WALLET (tiền mặt đã thu qua shipper, hoàn ngay vào ví).
 * - BANK_TRANSFER -> SEPAY -> fallback MANUAL khi 422/off/missing origin tx.
 * - VNPay/MoMo/còn lại -> MANUAL.
 */
@Injectable()
export class RefundRouterService {
  private readonly logger = new Logger(RefundRouterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly walletProvider: WalletRefundProvider,
    private readonly sepayProvider: SepayRefundProvider,
    private readonly manualProvider: ManualRefundProvider,
    @Optional() private readonly vnpayProvider?: VnpayRefundProvider,
    @Optional() private readonly momoProvider?: MomoRefundProvider,
  ) {}

  pickChannel(order: any, request: any): RefundChannel {
    if (!order?.userId) return "MANUAL";
    const method = String(
      request?.method || request?.channel || "",
    ).toUpperCase();
    if (method === "WALLET") return "WALLET";
    const providers = (order?.payments || []).map((p: any) =>
      String(p?.provider),
    );
    if (providers.includes("BANK_TRANSFER")) return "SEPAY";
    if (
      providers.includes("VNPAY") &&
      String(process.env.VNPAY_REFUND_ENABLED || "false").toLowerCase() ===
        "true"
    )
      return "VNPAY";
    if (
      providers.includes("MOMO") &&
      String(process.env.MOMO_REFUND_ENABLED || "false").toLowerCase() ===
        "true"
    )
      return "MOMO";
    if (providers.includes("WALLET")) return "WALLET";
    if (providers.includes("COD")) return "WALLET";
    return "MANUAL";
  }

  /** Thực thi hoàn tiền theo kênh, persist kết quả lên RefundRequest. Chỉ COMPLETED mới cộng sổ ở orders.service. */
  async processRefund(
    request: any,
    orderWithPayments: any,
  ): Promise<RefundResult> {
    const channel =
      request?.channel || this.pickChannel(orderWithPayments, request);
    // Runtime override lưu trong Settings (nếu có) thắng env cho SEPAY/VNPAY/MOMO.
    let runtimeEnabled: boolean | undefined;
    if (["SEPAY", "VNPAY", "MOMO"].includes(String(channel))) {
      const settings = await this.prisma.settings.findFirst({
        select: { refundChannels: true },
      });
      const overrides: any =
        settings?.refundChannels && typeof settings.refundChannels === "object"
          ? settings.refundChannels
          : {};
      const o = overrides[String(channel)];
      if (typeof o === "boolean") runtimeEnabled = o;
      else if (typeof o?.enabled === "boolean") runtimeEnabled = o.enabled;
      if (runtimeEnabled === false) {
        return {
          ok: false,
          status: "APPROVED",
          channel: "MANUAL",
          needsManualFallback: true,
          failureReason: "Kênh hoàn tiền đang tắt từ cấu hình vận hành",
        };
      }
    }
    const ctx = {
      request: { ...request, ...(runtimeEnabled !== undefined ? { runtimeEnabled } : {}) },
      order: orderWithPayments,
      payments: orderWithPayments?.payments || [],
    };

    let result: RefundResult;
    if (channel === "WALLET" && orderWithPayments?.userId) {
      result = await this.walletProvider.refund({
        ...ctx,
        request: { ...request, channel },
      });
    } else if (channel === "SEPAY") {
      if (!this.sepayProvider) {
        result = {
          ok: false,
          status: "APPROVED",
          channel: "MANUAL",
          needsManualFallback: true,
          failureReason: "Kênh SePay chưa khả dụng",
        };
      } else {
        result = await this.sepayProvider.refund({
          ...ctx,
          request: { ...request, channel },
        });
      }
    } else if (channel === "VNPAY") {
      if (!this.vnpayProvider) {
        result = {
          ok: false,
          status: "APPROVED",
          channel: "MANUAL",
          needsManualFallback: true,
          failureReason: "Kênh VNPay chưa khả dụng",
        };
      } else {
        result = await this.vnpayProvider.refund({
          ...ctx,
          request: { ...request, channel },
        });
      }
    } else if (channel === "MOMO") {
      if (!this.momoProvider) {
        result = {
          ok: false,
          status: "APPROVED",
          channel: "MANUAL",
          needsManualFallback: true,
          failureReason: "Kênh MoMo chưa khả dụng",
        };
      } else {
        result = await this.momoProvider.refund({
          ...ctx,
          request: { ...request, channel },
        });
      }
    } else {
      // MANUAL: nếu request đã APPROVED nghĩa là admin xác nhận đã chuyển tay -> COMPLETED
      result = await this.manualProvider.refund({
        ...ctx,
        request: { ...request, channel: "MANUAL" },
      });
    }

    return result;
  }
}
