import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "src/prismaClient/prisma.service";
import {
  IRefundProvider,
  RefundContext,
  RefundResult,
} from "../interfaces/refund-provider.interface";

/** SePay API v2: Bearer token, refund_amount, and only status=succeeded is final.
 * Contract: https://developer.sepay.vn/vi/sepay-api/v2/hoan-tien/hoan-tien-giao-dich
 */
@Injectable()
export class SepayRefundProvider implements IRefundProvider {
  readonly code = "SEPAY" as const;
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}
  canHandle(order: any) {
    return order?.payments?.some((p: any) => p.provider === "BANK_TRANSFER");
  }

  private uncertain(
    reason: string,
    rawResponse?: any,
    externalRefundId?: string,
  ): RefundResult {
    return {
      ok: false,
      status: "PROCESSING",
      channel: "SEPAY",
      failureReason: reason,
      rawResponse: rawResponse || { uncertain: true },
      externalRefundId,
    };
  }
  private manual(reason: string, request: any): RefundResult {
    // A lease recovered after a crash may already have paid. Never switch that to manual.
    if (request.resumed || request.externalRefundId)
      return this.uncertain(
        reason,
        request.rawResponse,
        request.externalRefundId,
      );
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
        : String(this.config.get("SEPAY_REFUND_ENABLED")) === "true";
    if (!enabled)
      return this.manual(
        "Kênh SePay tự động đang tắt; cần đối soát hoàn thủ công.",
        request,
      );
    if (
      this.config.get("SEPAY_REFUND_MOCK_SUCCESS") === "true" &&
      process.env.NODE_ENV !== "production"
    ) {
      return {
        ok: true,
        status: "COMPLETED",
        channel: "SEPAY",
        externalRefundId: `mock-${request.id}`,
        rawResponse: { mocked: true },
      };
    }
    const token = this.config.get<string>("SEPAY_API_TOKEN");
    const bankAccountId = this.config.get<string>("SEPAY_BANK_ACCOUNT_ID");
    if (!token || !bankAccountId)
      return this.manual(
        "Thiếu API Token hoặc UUID tài khoản SePay v2.",
        request,
      );
    const bankPayment = order.payments?.find(
      (p: any) =>
        p.provider === "BANK_TRANSFER" &&
        ["PAID", "REFUNDED"].includes(p.status),
    );
    let raw: any;
    try {
      raw =
        typeof bankPayment?.raw === "string"
          ? JSON.parse(bankPayment.raw)
          : bankPayment?.raw;
    } catch {
      raw = null;
    }
    const originId =
      request.rawResponse?.originTransactionId ||
      raw?.id ||
      raw?.transaction_id;
    if (!originId)
      return this.manual(
        "Chưa xác minh được ID giao dịch thu gốc; không tìm gần đúng theo mã đơn.",
        request,
      );
    const base = (
      this.config.get<string>("SEPAY_API_BASE_URL") ||
      "https://userapi.sepay.vn"
    ).replace(/\/$/, "");
    const externalRefundId = request.externalRefundId;
    const path = externalRefundId
      ? `/v2/bank-accounts/${encodeURIComponent(bankAccountId)}/refunds/${encodeURIComponent(externalRefundId)}`
      : `/v2/transactions/${encodeURIComponent(String(originId))}/refund`;
    try {
      const res = await fetch(base + path, {
        method: externalRefundId ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(!externalRefundId
            ? {
                "X-Idempotency-Key":
                  request.idempotencyKey || `refund-${request.id}`,
              }
            : {}),
        },
        ...(!externalRefundId
          ? { body: JSON.stringify({ refund_amount: Number(request.amount) }) }
          : {}),
        signal: AbortSignal.timeout(15000),
      });
      const json: any = await res.json().catch(() => null);
      const data = json?.data;
      const id = data?.refund_id || externalRefundId;
      const rawResponse = {
        originTransactionId: String(originId),
        response: json || {},
        uncertain: true,
      };
      if (
        res.ok &&
        json?.status === "success" &&
        data?.status === "succeeded" &&
        Number(data.amount) === Number(request.amount) &&
        data.currency === "VND"
      ) {
        return {
          ok: true,
          status: "COMPLETED",
          channel: "SEPAY",
          externalRefundId: id,
          rawResponse: { ...rawResponse, uncertain: false },
        };
      }
      if (res.ok && ["failed", "rejected"].includes(data?.status))
        return {
          ok: false,
          status: "FAILED",
          channel: "SEPAY",
          externalRefundId: id,
          failureReason: `SePay đã trả kết quả cuối: ${data.status}`,
          rawResponse: { ...rawResponse, uncertain: false },
        };
      const code = json?.error_code || json?.error?.code;
      if (
        res.status === 422 &&
        ["unsupported_bank", "not_available"].includes(code) &&
        !request.resumed &&
        !externalRefundId
      ) {
        return {
          ...this.manual(
            `SePay từ chối trước khi chuyển tiền: ${code}`,
            request,
          ),
          rawResponse: { ...rawResponse, uncertain: false },
        };
      }
      return this.uncertain(
        `SePay chưa xác nhận tiền đã hoàn (${data?.status || code || res.status}). Giữ hạn mức và đối soát cùng khóa.`,
        rawResponse,
        id,
      );
    } catch (error) {
      return this.uncertain(
        `Chưa rõ kết quả SePay: ${(error as Error).message}. Không chuyển tay trước khi đối soát.`,
        { originTransactionId: String(originId), uncertain: true },
        externalRefundId,
      );
    }
  }
}
