import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as crypto from "crypto";
import {
  IRefundProvider,
  RefundContext,
  RefundResult,
} from "../interfaces/refund-provider.interface";

/**
 * VNPay refund API (merchant_webapi/api/transaction).
 * Disabled by default (VNPAY_REFUND_ENABLED=false) so existing manual flow stays intact.
 * Must be verified against VNPay sandbox before enabling in production.
 */
@Injectable()
export class VnpayRefundProvider implements IRefundProvider {
  readonly code = "VNPAY" as const;
  private readonly logger = new Logger(VnpayRefundProvider.name);

  constructor(private readonly config: ConfigService) {}

  canHandle(order: any) {
    return order?.payments?.some((p: any) => p.provider === "VNPAY");
  }

  private uncertain(reason: string, rawResponse?: any, externalRefundId?: string): RefundResult {
    return {
      ok: false,
      status: "PROCESSING",
      channel: "VNPAY",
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

  private formatDate(d: Date): string {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(
      d.getHours(),
    )}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  async refund({ request, order }: RefundContext): Promise<RefundResult> {
    const enabled =
      typeof (request as any)?.runtimeEnabled === "boolean"
        ? (request as any).runtimeEnabled
        : String(this.config.get("VNPAY_REFUND_ENABLED") || "false").toLowerCase() ===
          "true";
    if (!enabled)
      return this.manual(
        "Hoàn tự động VNPay đang tắt (VNPAY_REFUND_ENABLED=false). Chuyển hoàn thủ công.",
        request,
      );
    const tmnCode = this.config.get<string>("VNPAY_TMN_CODE");
    const secret = this.config.get<string>("VNPAY_HASH_SECRET");
    if (!tmnCode || !secret)
      return this.manual("Thiếu VNPAY_TMN_CODE/VNPAY_HASH_SECRET.", request);

    const payment = order.payments?.find(
      (p: any) =>
        p.provider === "VNPAY" && ["PAID", "REFUNDED"].includes(p.status),
    );
    let raw: any = payment?.raw;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = null;
      }
    }
    const transactionNo = raw?.vnp_TransactionNo || raw?.vnp_transaction_no;
    const txnRef = raw?.vnp_TxnRef || order.code;
    if (!payment || !transactionNo)
      return this.manual(
        "Thiếu mã giao dịch VNPay gốc (vnp_TransactionNo); không hoàn tự động.",
        request,
      );

    const isFull = BigInt(request.amount) >= BigInt(payment.amount);
    const reqId =
      request.externalRefundId ||
      String(request.idempotencyKey || request.id)
        .replace(/[^A-Za-z0-9]/g, "")
        .slice(0, 32) ||
      `RF${Date.now()}`;
    const apiUrl =
      this.config.get<string>("VNPAY_REFUND_API_URL") ||
      "https://sandbox.vnpayment.vn/merchant_webapi/api/transaction";
    const params: Record<string, string> = {
      vnp_RequestId: reqId,
      vnp_Version: "2.1.0",
      vnp_Command: "refund",
      vnp_TmnCode: tmnCode,
      vnp_TransactionType: isFull ? "01" : "02",
      vnp_TxnRef: String(txnRef),
      vnp_Amount: String(Number(request.amount) * 100),
      vnp_TransactionNo: String(transactionNo),
      vnp_OrderInfo: `Hoan tien don ${order.code}`.slice(0, 255),
      vnp_CreateBy: "MegaMart",
      vnp_CreateDate: this.formatDate(new Date()),
      vnp_IpAddr: "127.0.0.1",
    };
    const hashData = [
      params.vnp_RequestId,
      params.vnp_Version,
      params.vnp_Command,
      params.vnp_TmnCode,
      params.vnp_TransactionType,
      params.vnp_TxnRef,
      params.vnp_Amount,
      params.vnp_TransactionNo,
      params.vnp_OrderInfo,
      params.vnp_CreateBy,
      params.vnp_CreateDate,
      params.vnp_IpAddr,
    ].join("|");
    const secureHash = crypto
      .createHmac("sha512", secret)
      .update(hashData)
      .digest("hex");
    try {
      const res = await fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...params, vnp_SecureHash: secureHash }),
        signal: AbortSignal.timeout(15000),
      });
      const json: any = await res.json().catch(() => null);
      if (res.ok && json?.vnp_ResponseCode === "00") {
        return {
          ok: true,
          status: "COMPLETED",
          channel: "VNPAY",
          externalRefundId: reqId,
          rawResponse: json,
        };
      }
      if (json && json.vnp_ResponseCode && json.vnp_ResponseCode !== "00") {
        return {
          ok: false,
          status: "FAILED",
          channel: "VNPAY",
          externalRefundId: reqId,
          failureReason: `VNPay từ chối hoàn tiền: ${json.vnp_ResponseCode} - ${json.vnp_Message || ""}`,
          rawResponse: json,
        };
      }
      return this.uncertain(
        `VNPay chưa xác nhận kết quả (HTTP ${res.status}). Giữ hạn mức để đối soát.`,
        { response: json, requestId: reqId, uncertain: true },
        reqId,
      );
    } catch (error) {
      this.logger.warn(`VNPay refund network error ${request.id}: ${(error as Error).message}`);
      return this.uncertain(
        `Lỗi mạng khi hoàn VNPay: ${(error as Error).message}. Không chuyển tay trước khi đối soát.`,
        { requestId: reqId, uncertain: true },
        reqId,
      );
    }
  }
}
