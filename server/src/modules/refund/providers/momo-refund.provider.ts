import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as crypto from "crypto";
import {
  IRefundProvider,
  RefundContext,
  RefundResult,
} from "../interfaces/refund-provider.interface";

/**
 * MoMo refund API v2 (partner refund endpoint).
 * Disabled by default (MOMO_REFUND_ENABLED=false). MoMo payments here are currently
 * manual transfers, so raw.transId is normally absent and the provider falls back
 * to manual refund unless a transaction id was captured.
 */
@Injectable()
export class MomoRefundProvider implements IRefundProvider {
  readonly code = "MOMO" as const;
  private readonly logger = new Logger(MomoRefundProvider.name);

  constructor(private readonly config: ConfigService) {}

  canHandle(order: any) {
    return order?.payments?.some((p: any) => p.provider === "MOMO");
  }

  private uncertain(reason: string, rawResponse?: any, externalRefundId?: string): RefundResult {
    return {
      ok: false,
      status: "PROCESSING",
      channel: "MOMO",
      failureReason: reason,
      rawResponse: rawResponse || { uncertain: true },
      externalRefundId,
    };
  }

  private manual(reason: string, request: any): RefundResult {
    if (request.resumed || request.externalRefundId)
      return this.uncertain(reason, request.rawResponse, request.externalRefundId);
    return {
      ok: false,
      status: "APPROVED",
      channel: "MANUAL",
      needsManualFallback: true,
      failureReason: reason,
    };
  }

  async refund({ request, order }: RefundContext): Promise<RefundResult> {
    const enabled =
      typeof (request as any)?.runtimeEnabled === "boolean"
        ? (request as any).runtimeEnabled
        : String(this.config.get("MOMO_REFUND_ENABLED") || "false").toLowerCase() ===
          "true";
    if (!enabled)
      return this.manual(
        "Hoàn tự động MoMo đang tắt (MOMO_REFUND_ENABLED=false). Chuyển hoàn thủ công.",
        request,
      );
    const partnerCode = this.config.get<string>("MOMO_PARTNER_CODE");
    const accessKey = this.config.get<string>("MOMO_ACCESS_KEY");
    const secretKey = this.config.get<string>("MOMO_SECRET_KEY");
    if (!partnerCode || !accessKey || !secretKey)
      return this.manual("Thiếu cấu hình MoMo refund.", request);

    const payment = order.payments?.find(
      (p: any) =>
        p.provider === "MOMO" && ["PAID", "REFUNDED"].includes(p.status),
    );
    let raw: any = payment?.raw;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = null;
      }
    }
    const transId = raw?.transId || raw?.transactionId;
    if (!payment || !transId)
      return this.manual(
        "Chưa có mã giao dịch MoMo (transId) để hoàn tự động.",
        request,
      );

    const requestId =
      request.externalRefundId ||
      String(request.idempotencyKey || request.id)
        .replace(/[^A-Za-z0-9]/g, "")
        .slice(0, 40) ||
      `MM${Date.now()}`;
    const amount = String(Number(request.amount));
    const description = `Hoan tien don ${order.code}`.slice(0, 255);
    const orderId = order.code;
    const apiUrl =
      this.config.get<string>("MOMO_REFUND_URL") ||
      "https://payment.momo.vn/v2/gateway/api/refund";
    const rawSignature = `accessKey=${accessKey}&amount=${amount}&description=${description}&orderId=${orderId}&partnerCode=${partnerCode}&requestId=${requestId}&requestType=refund_momo_wallet&transId=${transId}`;
    const signature = crypto
      .createHmac("sha256", secretKey)
      .update(rawSignature)
      .digest("hex");
    try {
      const res = await fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          partnerCode,
          orderId,
          requestId,
          amount: Number(request.amount),
          transId,
          requestType: "refund_momo_wallet",
          description,
          lang: "vi",
          signature,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const json: any = await res.json().catch(() => null);
      if (res.ok && Number(json?.resultCode) === 0) {
        return {
          ok: true,
          status: "COMPLETED",
          channel: "MOMO",
          externalRefundId: json?.transId ? String(json.transId) : requestId,
          rawResponse: json,
        };
      }
      if (json && json.resultCode !== undefined && Number(json.resultCode) !== 0) {
        return {
          ok: false,
          status: "FAILED",
          channel: "MOMO",
          externalRefundId: requestId,
          failureReason: `MoMo từ chối hoàn tiền: ${json.resultCode} - ${json.message || ""}`,
          rawResponse: json,
        };
      }
      return this.uncertain(
        `MoMo chưa xác nhận kết quả (HTTP ${res.status}). Giữ hạn mức để đối soát.`,
        { response: json, requestId, uncertain: true },
        requestId,
      );
    } catch (error) {
      this.logger.warn(`MoMo refund network error ${request.id}: ${(error as Error).message}`);
      return this.uncertain(
        `Lỗi mạng khi hoàn MoMo: ${(error as Error).message}. Không chuyển tay trước khi đối soát.`,
        { requestId, uncertain: true },
        requestId,
      );
    }
  }
}
