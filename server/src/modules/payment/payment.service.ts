import { ForbiddenException, BadRequestException } from "@nestjs/common";
import { WebhookInboxService } from "../webhook-inbox/webhook-inbox.service";
import {
  Injectable,
  HttpException,
  HttpStatus,
  Inject,
  forwardRef,
} from "@nestjs/common";
import { PrismaService } from "src/prismaClient/prisma.service";
import { ConfigService } from "@nestjs/config";
import { PaymentProvider, PaymentStatus, OrderStatus } from "@prisma/client";
import { LoyaltyService } from "../loyalty/loyalty.service";
import { EmailService } from "../email/email.service";
import * as crypto from "crypto";
import * as querystring from "qs";

@Injectable()
export class PaymentService {
  private vnpayUrl: string;
  private vnpayTmnCode: string;
  private vnpayHashSecret: string;
  private vnpayReturnUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(forwardRef(() => LoyaltyService))
    private readonly loyaltyService: LoyaltyService,
    private readonly emailService: EmailService,
    private readonly inbox: WebhookInboxService,
  ) {
    // VNPay configuration
    this.vnpayUrl =
      this.configService.get("VNPAY_URL") ||
      "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html";
    this.vnpayTmnCode = this.configService.get("VNPAY_TMN_CODE") || "";
    this.vnpayHashSecret = this.configService.get("VNPAY_HASH_SECRET") || "";
    this.vnpayReturnUrl =
      this.configService.get("VNPAY_RETURN_URL") ||
      "http://localhost:3000/payment/vnpay-return";
  }

  onModuleInit() {
    this.inbox.register("SEPAY", (payload) =>
      this.processBankTransferWebhook(payload),
    );
  }

  async assertOrderAccess(
    orderId: string,
    actor: { userId?: string; role?: string },
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (!order)
      throw new HttpException("Không tìm thấy đơn", HttpStatus.NOT_FOUND);
    if (
      !actor?.userId ||
      (actor.role !== "ADMIN" && order.userId !== actor.userId)
    )
      throw new ForbiddenException("Không có quyền truy cập thanh toán");
    return order;
  }

  private envRefundEnabled(code: string) {
    return (
      String(process.env[`${code}_REFUND_ENABLED`] || "false").toLowerCase() ===
      "true"
    );
  }

  private refundChannelReady(code: string) {
    if (code === "SEPAY")
      return !!(process.env.SEPAY_API_TOKEN && process.env.SEPAY_BANK_ACCOUNT_ID);
    if (code === "VNPAY")
      return !!(process.env.VNPAY_TMN_CODE && process.env.VNPAY_HASH_SECRET);
    if (code === "MOMO")
      return !!(
        process.env.MOMO_PARTNER_CODE &&
        process.env.MOMO_ACCESS_KEY &&
        process.env.MOMO_SECRET_KEY
      );
    return code === "WALLET" || code === "MANUAL";
  }

  /** Trạng thái kênh hoàn tiền + override runtime lưu trong Settings. */
  async getRefundChannels() {
    const settings = await this.prisma.settings.findFirst();
    const overrides: Record<string, any> =
      settings?.refundChannels && typeof settings.refundChannels === "object"
        ? (settings.refundChannels as Record<string, any>)
        : {};
    const channels = [
      {
        code: "WALLET",
        name: "Ví MegaMart",
        detail: "Hoàn ngay vào ví nội bộ, không phụ thuộc đối tác.",
      },
      {
        code: "SEPAY",
        name: "SePay (chuyển khoản ngân hàng)",
        detail:
          "Cần SEPAY_API_TOKEN, SEPAY_BANK_ACCOUNT_ID và xác minh luồng tiền thật trên sandbox.",
      },
      {
        code: "VNPAY",
        name: "VNPAY",
        detail:
          "Cần VNPAY_TMN_CODE/HASH_SECRET; dùng VNPAY_REFUND_API_URL sandbox trước khi bật production.",
      },
      {
        code: "MOMO",
        name: "MoMo",
        detail:
          "Cần MOMO_PARTNER_CODE/ACCESS_KEY/SECRET_KEY và raw transId từ giao dịch MoMo; thanh toán MoMo QR đã hỗ trợ tạo giao dịch.",
      },
      {
        code: "MANUAL",
        name: "Hoàn thủ công",
        detail: "Luôn sẵn sàng làm phương án fallback / đối soát tay.",
      },
    ].map((c) => {
      const base = c.code === "WALLET" || c.code === "MANUAL";
      const override = overrides[c.code];
      const envEnabled = base ? true : this.envRefundEnabled(c.code);
      const enabled =
        typeof override === "boolean"
          ? override
          : typeof override?.enabled === "boolean"
            ? override.enabled
            : envEnabled;
      return {
        ...c,
        enabled,
        ready: base ? true : this.refundChannelReady(c.code),
        source:
          typeof override === "boolean" ||
          typeof override?.enabled === "boolean"
            ? "runtime"
            : "env",
        envEnabled,
        updatedAt: override?.updatedAt || null,
      };
    });
    return {
      note: "Bật/tắt runtime lưu trong Settings (không cần restart). Credentials vẫn lấy từ biến môi trường server; chỉ bật kênh tự động sau khi xác minh sandbox.",
      channels,
    };
  }

  /** Bật/tắt runtime một kênh hoàn tiền (không lưu/đổi secret). */
  async setRefundChannelEnabled(
    code: string,
    enabled: boolean,
    actorId?: string,
  ) {
    const valid = ["WALLET", "SEPAY", "VNPAY", "MOMO", "MANUAL"];
    if (!valid.includes(code) || typeof enabled !== "boolean")
      throw new BadRequestException("Kênh hoàn tiền hoặc trạng thái không hợp lệ");
    if (code === "WALLET" || code === "MANUAL")
      throw new BadRequestException("Kênh nội bộ không thể tắt");
    if (enabled && !this.refundChannelReady(code))
      throw new BadRequestException(
        "Kênh chưa đủ credentials trong biến môi trường để bật",
      );
    let settings = await this.prisma.settings.findFirst();
    if (!settings)
      settings = await this.prisma.settings.create({ data: {} });
    const current =
      settings.refundChannels && typeof settings.refundChannels === "object"
        ? (settings.refundChannels as Record<string, any>)
        : {};
    const next = {
      ...current,
      [code]: { enabled, updatedAt: new Date().toISOString(), updatedBy: actorId || null },
    };
    await this.prisma.settings.update({
      where: { id: settings.id },
      data: { refundChannels: next as any },
    });
    return this.getRefundChannels();
  }

  /** Kiểm tra override runtime cho router/provider; undefined = dùng env. */
  async getRuntimeRefundEnabled(code: string): Promise<boolean | undefined> {
    const settings = await this.prisma.settings.findFirst({
      select: { refundChannels: true },
    });
    const overrides: any =
      settings?.refundChannels && typeof settings.refundChannels === "object"
        ? settings.refundChannels
        : {};
    const o = overrides[code];
    if (typeof o === "boolean") return o;
    if (typeof o?.enabled === "boolean") return o.enabled;
    return undefined;
  }

  /**
   * Tạo giao dịch MoMo QR (requestType captureWallet). Khi MOMO_MOCK=true
   * (dev/test) trả về URL/qrCode mock nội bộ, không gọi mạng.
   */
  async createMoMoPayment(orderId: string, ipAddr?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { payments: true },
    });
    if (!order)
      throw new HttpException("Không tìm thấy đơn hàng", HttpStatus.NOT_FOUND);
    const pending = order.payments.find(
      (p) =>
        String(p.provider) === "MOMO" && p.status === PaymentStatus.PENDING,
    );
    if (!pending)
      throw new BadRequestException("Đơn không còn khoản MoMo chờ thanh toán");
    if (["CANCELED", "REFUNDED", "FAILED"].includes(order.status))
      throw new BadRequestException("Đơn không còn hiệu lực thanh toán");
    const amount = Number(pending.amount);
    const mock = String(process.env.MOMO_MOCK || "false") === "true";
    const partnerCode = process.env.MOMO_PARTNER_CODE || "";
    const accessKey = process.env.MOMO_ACCESS_KEY || "";
    const secretKey = process.env.MOMO_SECRET_KEY || "";
    const requestId = `MM${Date.now()}${Math.floor(Math.random() * 10000)}`;
    const orderInfo = `Thanh toan don hang ${order.code}`;
    const redirectUrl =
      process.env.MOMO_RETURN_URL ||
      `${(process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "")}/profile/orders/${order.id}`;
    const ipnUrl =
      process.env.MOMO_IPN_URL ||
      `${(process.env.API_PUBLIC_URL || "http://localhost:3001").replace(/\/$/, "")}/api/payment/momo-ipn`;
    if (mock) {
      const payUrl = `${redirectUrl}?momo=1&orderCode=${encodeURIComponent(order.code)}&mock=true`;
      const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(order.code)}`;
      const raw = { mock: true, requestId, orderId: order.code, amount, payUrl, qrCodeUrl };
      await this.prisma.payment.update({
        where: { id: pending.id },
        data: { raw: raw as any },
      });
      return { ...raw, provider: "MOMO", mock: true };
    }
    if (!partnerCode || !accessKey || !secretKey)
      throw new BadRequestException("MoMo chưa được cấu hình");
    const createUrl =
      process.env.MOMO_CREATE_URL ||
      "https://test-payment.momo.vn/v2/gateway/api/create";
    const rawSignature = [
      `accessKey=${accessKey}`,
      `amount=${amount}`,
      "extraData=",
      `ipnUrl=${ipnUrl}`,
      `orderId=${order.code}`,
      `orderInfo=${orderInfo}`,
      `partnerCode=${partnerCode}`,
      `redirectUrl=${redirectUrl}`,
      `requestId=${requestId}`,
      "requestType=captureWallet",
    ].join("&");
    const signature = crypto
      .createHmac("sha256", secretKey)
      .update(rawSignature)
      .digest("hex");
    const body = {
      partnerCode,
      partnerName: process.env.MOMO_PARTNER_NAME || "MegaMart",
      storeId: process.env.MOMO_STORE_ID || "MegaMart",
      requestId,
      amount,
      orderId: order.code,
      orderInfo,
      redirectUrl,
      ipnUrl,
      lang: "vi",
      extraData: "",
      requestType: "captureWallet",
      signature,
    };
    const res = await fetch(createUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const json: any = await res.json().catch(() => null);
    if (!res.ok || !json || Number(json.resultCode) !== 0)
      throw new BadRequestException(
        json?.message || "MoMo tạo giao dịch thất bại",
      );
    const raw = { ...json, requestId, orderId: order.code, amount };
    await this.prisma.payment.update({
      where: { id: pending.id },
      data: { raw: raw as any },
    });
    return {
      provider: "MOMO",
      mock: false,
      payUrl: json.payUrl || null,
      qrCodeUrl: json.qrCodeUrl || null,
      deeplink: json.deeplink || null,
      requestId,
      orderId: order.code,
      amount,
    };
  }

  /** Xác minh IPN MoMo (resultCode=0 thành công) và ghi nhận thanh toán idempotent. */
  async handleMoMoIpn(body: any) {
    const secretKey = process.env.MOMO_SECRET_KEY || "";
    const accessKey = process.env.MOMO_ACCESS_KEY || "";
    if (!secretKey || !accessKey)
      throw new BadRequestException("MoMo chưa được cấu hình");
    const fields = [
      "amount",
      "extraData",
      "message",
      "orderId",
      "orderInfo",
      "orderType",
      "partnerCode",
      "payType",
      "requestId",
      "responseTime",
      "resultCode",
      "transId",
    ];
    const rawSignature =
      `accessKey=${accessKey}&` +
      fields.map((f) => `${f}=${body?.[f] ?? ""}`).join("&");
    const expected = crypto
      .createHmac("sha256", secretKey)
      .update(rawSignature)
      .digest("hex");
    const provided = String(body?.signature || "");
    if (
      provided.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))
    )
      throw new BadRequestException("Chữ ký IPN MoMo không hợp lệ");
    if (Number(body?.resultCode) !== 0) {
      return { resultCode: 0, message: "acknowledged non-success" };
    }
    const order = await this.prisma.order.findUnique({
      where: { code: String(body?.orderId || "") },
    });
    if (!order) return { resultCode: 1, message: "Order not found" };
    await this.applyReceipt(
      "MOMO",
      String(body?.transId || body?.requestId || ""),
      order.code,
      Number(body?.amount || 0),
      body,
    );
    return { resultCode: 0, message: "success" };
  }

  // Create payment URL for VNPay
  async createVNPayPaymentUrl(
    orderId: string,
    ipAddr: string,
  ): Promise<string> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { payments: true },
    });

    if (!order) {
      throw new HttpException(
        { success: false, message: "Không tìm thấy đơn hàng" },
        HttpStatus.NOT_FOUND,
      );
    }

    const createDate = this.formatDate(new Date());
    const pendingOnlinePayment = order.payments.find(
      (p) =>
        String(p.provider) === "VNPAY" && p.status === PaymentStatus.PENDING,
    );
    if (
      !pendingOnlinePayment ||
      ["CANCELED", "REFUNDED", "FAILED"].includes(order.status)
    )
      throw new BadRequestException("Đơn không còn khoản VNPay chờ thanh toán");
    if (!this.vnpayHashSecret || !this.vnpayTmnCode)
      throw new BadRequestException("VNPay chưa được cấu hình");
    const amount = Number(pendingOnlinePayment.amount) * 100; // VNPay requires amount in smallest currency unit

    let vnpParams: any = {
      vnp_Version: "2.1.0",
      vnp_Command: "pay",
      vnp_TmnCode: this.vnpayTmnCode,
      vnp_Locale: "vn",
      vnp_CurrCode: "VND",
      vnp_TxnRef: order.code,
      vnp_OrderInfo: `Thanh toan don hang ${order.code}`,
      vnp_OrderType: "other",
      vnp_Amount: amount,
      vnp_ReturnUrl: this.vnpayReturnUrl,
      vnp_IpAddr: ipAddr,
      vnp_CreateDate: createDate,
    };

    // Sort params
    vnpParams = this.sortObject(vnpParams);

    const signData = this.buildVnpaySignData(vnpParams);
    const hmac = crypto.createHmac("sha512", this.vnpayHashSecret);
    const signed = hmac.update(Buffer.from(signData, "utf-8")).digest("hex");
    vnpParams["vnp_SecureHash"] = signed;

    const paymentUrl =
      this.vnpayUrl + "?" + querystring.stringify(vnpParams, { encode: false });

    return paymentUrl;
  }

  // Handle VNPay callback
  async handleVNPayCallback(params: any): Promise<any> {
    if (!this.vnpayHashSecret || !this.vnpayTmnCode)
      throw new BadRequestException("VNPay chưa được cấu hình");
    const vnpParams = { ...params };
    const hash = vnpParams.vnp_SecureHash;
    delete vnpParams.vnp_SecureHash;
    delete vnpParams.vnp_SecureHashType;
    const signData = this.buildVnpaySignData(vnpParams);
    const signed = crypto
      .createHmac("sha512", this.vnpayHashSecret)
      .update(Buffer.from(signData, "utf-8"))
      .digest("hex");
    if (
      typeof hash !== "string" ||
      hash.length !== signed.length ||
      !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(signed))
    )
      throw new BadRequestException("Chữ ký không hợp lệ");
    if (
      vnpParams.vnp_TmnCode !== this.vnpayTmnCode ||
      (vnpParams.vnp_CurrCode && vnpParams.vnp_CurrCode !== "VND")
    )
      throw new BadRequestException("Sai cấu hình giao dịch VNPay");
    const order = await this.prisma.order.findUnique({
      where: { code: String(vnpParams.vnp_TxnRef) },
    });
    if (!order)
      throw new HttpException("Không tìm thấy đơn", HttpStatus.NOT_FOUND);
    if (
      vnpParams.vnp_ResponseCode !== "00" ||
      (vnpParams.vnp_TransactionStatus &&
        vnpParams.vnp_TransactionStatus !== "00")
    ) {
      await this.prisma.payment.updateMany({
        where: { orderId: order.id, provider: "VNPAY", status: "PENDING" },
        data: { status: "FAILED", raw: vnpParams },
      });
      return {
        success: false,
        orderCode: order.code,
        message: "Thanh toán chưa thành công",
      };
    }
    const rawAmount = Number(vnpParams.vnp_Amount);
    if (
      !Number.isSafeInteger(rawAmount) ||
      rawAmount <= 0 ||
      rawAmount % 100 !== 0 ||
      !vnpParams.vnp_TransactionNo
    )
      throw new BadRequestException("Giao dịch VNPay không hợp lệ");
    const receipt = await this.applyReceipt(
      "VNPAY",
      String(vnpParams.vnp_TransactionNo),
      order.code,
      rawAmount / 100,
      vnpParams,
    );
    return {
      success: receipt.status === "APPLIED",
      orderCode: order.code,
      message: receipt.reason || "Đã ghi nhận thanh toán",
    };
  }

  private async applyReceipt(
    provider: "VNPAY" | "BANK_TRANSFER" | "MOMO",
    externalId: string,
    code: string | null,
    amount: number,
    raw: any,
    invalidReason?: string,
  ) {
    const receipt = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`receipt:${provider}:${externalId}`}, 0))::text`;
      const prior = await tx.paymentReceipt.findUnique({
        where: { provider_externalId: { provider, externalId } },
      });
      if (prior) return prior;
      const order = code
        ? await tx.order.findUnique({ where: { code } })
        : null;
      let reason =
        invalidReason || (!order ? "Không khớp chính xác mã đơn" : null);
      if (order)
        await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${order.id} FOR UPDATE`;
      const current = order
        ? await tx.order.findUniqueOrThrow({
            where: { id: order.id },
            include: { payments: true },
          })
        : null;
      const payment = current?.payments.find(
        (p) =>
          p.provider === provider && ["PENDING", "FAILED"].includes(p.status),
      );
      if (!reason && (!payment || Number(payment.amount) !== amount))
        reason =
          "Sai số tiền hoặc không có khoản phải thu phù hợp; cần đối soát";
      let status = reason ? "REVIEW" : "APPLIED";
      if (!reason && payment && current) {
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: "PAID",
            settledAmount: payment.amount,
            settledAt: new Date(),
            raw,
          },
        });
        if (["CANCELED", "FAILED", "REFUNDED"].includes(current.status)) {
          status = "REVIEW";
          reason = "Tiền đến sau khi đơn kết thúc; cần xử lý hoàn/đối soát";
        } else if (
          current.status === "PENDING" &&
          current.payments.every(
            (p) => p.id === payment.id || p.status === "PAID",
          )
        ) {
          await tx.order.update({
            where: { id: current.id },
            data: { status: "PAID" },
          });
          await tx.orderStatusHistory.create({
            data: {
              orderId: current.id,
              fromStatus: current.status,
              toStatus: "PAID",
              changedBy: "SYSTEM",
              reason: `Đã nhận ${provider} ${externalId}`,
            },
          });
        }
      }
      return tx.paymentReceipt.create({
        data: {
          provider,
          externalId,
          orderId: current?.id,
          amount: BigInt(amount),
          raw,
          status,
          reason,
        },
      });
    });
    if (receipt.orderId && receipt.status === "APPLIED")
      void this.emailService.sendInvoice(receipt.orderId).catch(() => {});
    return receipt;
  }

  // Process COD payment
  async processCODPayment(orderId: string): Promise<any> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { payments: true },
    });

    if (!order) {
      throw new HttpException(
        { success: false, message: "Không tìm thấy đơn hàng" },
        HttpStatus.NOT_FOUND,
      );
    }

    // This endpoint is informational; a customer must never reset a paid receipt.
    return {
      success: true,
      message: "Đơn hàng đã được tạo. Bạn sẽ thanh toán khi nhận hàng.",
      order,
    };
  }

  // Handle Bank Transfer Webhook (Generic)
  async processBankTransferWebhook(data: any): Promise<any> {
    const transactions = Array.isArray(data)
      ? data
      : Array.isArray(data.transactions)
        ? data.transactions
        : Array.isArray(data.data)
          ? data.data
          : [data];
    const results: any[] = [];
    const expectedAccount = this.configService.get<string>(
      "SEPAY_ACCOUNT_NUMBER",
    );
    if (!expectedAccount)
      throw new BadRequestException("Chưa cấu hình SEPAY_ACCOUNT_NUMBER");
    for (const item of transactions) {
      const externalId = String(item.id || "");
      const amount = Number(item.transferAmount);
      if (!externalId || !Number.isSafeInteger(amount) || amount <= 0)
        throw new BadRequestException(
          "Webhook thiếu mã giao dịch hoặc số tiền hợp lệ",
        );
      const content = String(
        item.content || item.description || "",
      ).toUpperCase();
      const matches = content.match(/\bORD(?:[-_]?[A-Z0-9]+)+\b/g) || [];
      const code = matches.length === 1 ? matches[0] : null;
      const reason =
        item.transferType !== "in"
          ? "Không phải giao dịch tiền vào"
          : String(item.accountNumber) !== String(expectedAccount)
            ? "Sai tài khoản nhận"
            : undefined;
      results.push(
        await this.applyReceipt(
          "BANK_TRANSFER",
          externalId,
          code,
          amount,
          item,
          reason,
        ),
      );
    }
    return results;
  }

  async settleCod(
    paymentId: string,
    amount: number,
    reference: string,
    actorId = "SYSTEM",
  ) {
    if (!Number.isSafeInteger(amount) || amount <= 0 || !reference?.trim())
      throw new BadRequestException("Cần số tiền nguyên dương và mã đối soát");
    reference = reference.trim();
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Payment" WHERE "id" = ${paymentId} FOR UPDATE`;
      const p = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
      });
      const prior = await tx.paymentSettlement.findUnique({
        where: { paymentId_reference: { paymentId, reference } },
      });
      if (prior) {
        if (prior.amount !== BigInt(amount))
          throw new BadRequestException("Chứng từ đã dùng cho số tiền khác");
        return p;
      }
      if (
        !["COD", "OTHER"].includes(p.provider) ||
        !["PAID", "REFUNDED"].includes(p.status) ||
        BigInt(amount) > p.amount - p.settledAmount
      )
        throw new BadRequestException(
          "Số tiền đối soát vượt số COD còn phải nhận",
        );
      await tx.paymentSettlement.create({
        data: {
          paymentId,
          amount: BigInt(amount),
          reference,
          createdBy: actorId,
        },
      });
      return tx.payment.update({
        where: { id: paymentId },
        data: {
          settledAmount: { increment: BigInt(amount) },
          settledAt: new Date(),
          settlementReference: reference,
        },
      });
    });
  }

  async settleShipmentCod(
    orderId: string,
    shipmentId: string,
    amount: number,
    reference: string,
    actorId = "SYSTEM",
  ) {
    if (!Number.isSafeInteger(amount) || amount <= 0 || !reference?.trim())
      throw new BadRequestException("Cần số tiền nguyên dương và mã đối soát");
    const ref = reference.trim();
    return this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const shipment = await tx.orderShipment.findUnique({
        where: { id: shipmentId },
      });
      if (!shipment || shipment.orderId !== orderId)
        throw new BadRequestException("Kiện hàng không thuộc đơn này");
      const shipStatus = String(shipment.shippingStatus || "").toLowerCase();
      if (["cancelled", "cancel"].includes(shipStatus) || shipment.codAmount <= 0n)
        throw new BadRequestException(
          "Kiện đã hủy hoặc không có COD để đối soát",
        );
      if (shipStatus !== "delivered")
        throw new BadRequestException(
          "Chỉ đối soát COD sau khi kiện hàng giao thành công",
        );
      const payment = await tx.payment.findFirst({
        where: {
          orderId,
          provider: { in: ["COD", "OTHER"] as any },
          status: { in: ["PAID", "REFUNDED"] },
        },
      });
      if (!payment)
        throw new BadRequestException("Đơn chưa có khoản COD đã thu");
      const settlementRef = `ship-${shipment.sequence}:${ref}`;
      // Idempotency phải kiểm tra trước số tiền còn lại: retry cùng chứng từ
      // sau khi đã đối soát đủ phải trả về kết quả cũ, không báo lỗi vượt.
      const prior = await tx.paymentSettlement.findUnique({
        where: {
          paymentId_reference: { paymentId: payment.id, reference: settlementRef },
        },
      });
      if (prior) {
        if (prior.amount !== BigInt(amount))
          throw new BadRequestException("Chứng từ đã dùng cho số tiền khác");
        return {
          payment,
          shipment: await tx.orderShipment.findUniqueOrThrow({
            where: { id: shipmentId },
          }),
        };
      }
      const shipmentRemaining = shipment.codAmount - shipment.codSettledAmount;
      if (BigInt(amount) > shipmentRemaining)
        throw new BadRequestException("Số tiền vượt COD còn phải nhận của kiện");
      if (BigInt(amount) > payment.amount - payment.settledAmount)
        throw new BadRequestException("Số tiền đối soát vượt khoản COD còn phải nhận");
      await tx.paymentSettlement.create({
        data: {
          paymentId: payment.id,
          amount: BigInt(amount),
          reference: settlementRef,
          createdBy: actorId,
        },
      });
      const updatedShipment = await tx.orderShipment.update({
        where: { id: shipmentId },
        data: { codSettledAmount: { increment: BigInt(amount) } },
      });
      const updatedPayment = await tx.payment.update({
        where: { id: payment.id },
        data: {
          settledAmount: { increment: BigInt(amount) },
          settledAt: new Date(),
          settlementReference: ref,
        },
      });
      return { payment: updatedPayment, shipment: updatedShipment };
    });
  }

  /**
   * Đối soát COD gộp: carrier/đối tác chuyển 1 khoản tiền cho nhiều kiện
   * (có thể nhiều đơn). Phân bổ FIFO (hoặc theo shipmentIds) vào từng kiện,
   * ghi PaymentSettlement + CodRemittanceAllocation trong một transaction.
   */
  async createCodRemittance(
    dto: {
      reference: string;
      amount: number;
      shipmentIds?: string[];
      orderId?: string;
      note?: string;
    },
    actorId = "SYSTEM",
  ) {
    const ref = String(dto?.reference || "").trim();
    const amount = Number(dto?.amount);
    if (!ref || !Number.isSafeInteger(amount) || amount <= 0)
      throw new BadRequestException("Cần số tiền nguyên dương và mã chứng từ gộp");
    return this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`cod-remit:${ref}`}, 0))::text`;
      const prior = await tx.codRemittance.findUnique({
        where: { reference: ref },
        include: {
          allocations: {
            include: {
              shipment: {
                include: { order: { select: { id: true, code: true } } },
              },
            },
          },
        },
      });
      if (prior) {
        if (prior.status === "REVERSED")
          throw new BadRequestException(
            "Chứng từ gộp đã bị hủy, vui lòng dùng mã chứng từ khác",
          );
        if (prior.amount !== BigInt(amount))
          throw new BadRequestException(
            "Chứng từ gộp đã dùng cho số tiền khác",
          );
        return prior;
      }
      const pre = await tx.orderShipment.findMany({
        where: {
          ...(dto.shipmentIds?.length
            ? { id: { in: dto.shipmentIds } }
            : {}),
          ...(dto.orderId ? { orderId: dto.orderId } : {}),
          shippingStatus: "delivered",
          codAmount: { gt: 0n },
        },
        select: { id: true, orderId: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      const orderIds = [...new Set(pre.map((s: any) => s.orderId))].sort();
      for (const oid of orderIds) {
        await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${oid} FOR UPDATE`;
      }
      const shipments = await tx.orderShipment.findMany({
        where: { id: { in: pre.map((s: any) => s.id) } },
        orderBy: [{ createdAt: "asc" }, { sequence: "asc" }, { id: "asc" }],
        include: {
          order: {
            select: {
              id: true,
              code: true,
              payments: {
                where: {
                  provider: { in: ["COD", "OTHER"] as any },
                  status: { in: ["PAID", "REFUNDED"] },
                },
              },
            },
          },
        },
      });
      const remittance = await tx.codRemittance.create({
        data: {
          reference: ref,
          amount: BigInt(amount),
          note: dto.note?.trim() || null,
          createdBy: actorId,
        },
      });
      let remaining = BigInt(amount);
      let allocated = 0n;
      for (const shipment of shipments) {
        if (remaining <= 0n) break;
        const shipRemaining = shipment.codAmount - shipment.codSettledAmount;
        if (shipRemaining <= 0n) continue;
        const payment = shipment.order.payments.find(
          (p: any) => p.amount - p.settledAmount > 0n,
        );
        if (!payment) continue;
        const payRemaining = BigInt(payment.amount) - BigInt(payment.settledAmount);
        const take = BigInt(
          Math.min(Number(remaining), Number(shipRemaining), Number(payRemaining)),
        );
        if (take <= 0n) continue;
        const settlement = await tx.paymentSettlement.create({
          data: {
            paymentId: payment.id,
            amount: take,
            reference: `remit:${ref}:ship:${shipment.id}`.slice(0, 180),
            createdBy: actorId,
          },
        });
        await tx.orderShipment.update({
          where: { id: shipment.id },
          data: { codSettledAmount: { increment: take } },
        });
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            settledAmount: { increment: take },
            settledAt: new Date(),
            settlementReference: ref,
          },
        });
        await tx.codRemittanceAllocation.create({
          data: {
            remittanceId: remittance.id,
            shipmentId: shipment.id,
            amount: take,
            paymentSettlementId: settlement.id,
          },
        });
        remaining = remaining - take;
        allocated = allocated + take;
      }
      if (remaining > 0n)
        throw new BadRequestException(
          `Số tiền vượt COD còn phải thu của các kiện đã chọn (${Number(BigInt(amount) - remaining)})`,
        );
      return tx.codRemittance.update({
        where: { id: remittance.id },
        data: { allocatedAmount: allocated },
        include: {
          allocations: {
            include: {
              shipment: {
                include: { order: { select: { id: true, code: true } } },
              },
            },
          },
        },
      });
    });
  }

  async listCodRemittances(
    query: {
      search?: string;
      from?: string;
      to?: string;
      status?: string;
    } = {},
  ) {
    const where: any = {};
    if (query.status && query.status !== "ALL") where.status = query.status;
    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { reference: { contains: q, mode: "insensitive" } },
        { note: { contains: q, mode: "insensitive" } },
      ];
    }
    const createdAt: any = {};
    if (query.from) {
      const d = new Date(query.from);
      if (!isNaN(d.getTime())) createdAt.gte = d;
    }
    if (query.to) {
      const d = new Date(query.to);
      if (!isNaN(d.getTime())) {
        d.setHours(23, 59, 59, 999);
        createdAt.lte = d;
      }
    }
    if (Object.keys(createdAt).length) where.createdAt = createdAt;
    return this.prisma.codRemittance.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        allocations: {
          include: {
            shipment: {
              include: {
                order: {
                  select: {
                    id: true,
                    code: true,
                    user: { select: { name: true, email: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
  }

  async getCodRemittance(id: string) {
    const r = await this.prisma.codRemittance.findUnique({
      where: { id },
      include: {
        allocations: {
          include: {
            shipment: {
              include: {
                order: {
                  select: {
                    id: true,
                    code: true,
                    status: true,
                    user: { select: { name: true, email: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!r) throw new BadRequestException("Không tìm thấy chứng từ COD");
    return r;
  }

  async reverseCodRemittance(id: string, reason: string, actorId = "SYSTEM") {
    if (!reason?.trim())
      throw new BadRequestException("Cần lý do hủy/điều chỉnh chứng từ");
    return this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT "id" FROM "CodRemittance" WHERE "id" = ${id} FOR UPDATE`;
      const r = await tx.codRemittance.findUnique({
        where: { id },
        include: { allocations: true },
      });
      if (!r) throw new BadRequestException("Không tìm thấy chứng từ COD");
      if (r.status === "REVERSED")
        throw new BadRequestException("Chứng từ đã bị hủy trước đó");
      for (const a of r.allocations || []) {
        const ship = await tx.orderShipment.findUnique({
          where: { id: a.shipmentId },
        });
        if (!ship) continue;
        if (ship.codSettledAmount < a.amount)
          throw new BadRequestException(
            "Số tiền đã đối soát của kiện nhỏ hơn chứng từ, không thể hủy",
          );
        await tx.orderShipment.update({
          where: { id: a.shipmentId },
          data: { codSettledAmount: { decrement: a.amount } },
        });
        if (a.paymentSettlementId) {
          const settlement = await tx.paymentSettlement.findUnique({
            where: { id: a.paymentSettlementId },
          });
          if (settlement) {
            const pay = await tx.payment.findUnique({
              where: { id: settlement.paymentId },
            });
            if (pay) {
              await tx.payment.update({
                where: { id: pay.id },
                data: {
                  settledAmount: {
                    decrement:
                      pay.settledAmount >= a.amount
                        ? a.amount
                        : pay.settledAmount,
                  },
                },
              });
            }
            await tx.paymentSettlement.delete({
              where: { id: settlement.id },
            });
          }
        }
      }
      return tx.codRemittance.update({
        where: { id },
        data: {
          status: "REVERSED",
          reversedAt: new Date(),
          reversedBy: actorId,
          reversalReason: reason.trim(),
        },
        include: {
          allocations: {
            include: {
              shipment: {
                include: {
                  order: { select: { id: true, code: true } },
                },
              },
            },
          },
        },
      });
    });
  }

  async resolveReceipt(id: string, note: string, actorId: string) {
    if (!note?.trim())
      throw new BadRequestException("Cần ghi chú và chứng từ đối soát");
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PaymentReceipt" WHERE "id" = ${id} FOR UPDATE`;
      const receipt = await tx.paymentReceipt.findUniqueOrThrow({
        where: { id },
      });
      if (receipt.status !== "REVIEW")
        throw new BadRequestException("Giao dịch không còn chờ đối soát");
      return tx.paymentReceipt.update({
        where: { id },
        data: {
          status: "RESOLVED",
          reason: `${receipt.reason || ""} | ${new Date().toISOString()} ${actorId}: ${note.trim().slice(0, 2000)}`,
        },
      });
    });
  }

  listReconciliation() {
    return this.prisma.paymentReceipt.findMany({
      where: { status: "REVIEW" },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  }

  // Get payment by order ID
  async getPaymentByOrderId(orderId: string): Promise<any> {
    const payments = await this.prisma.payment.findMany({
      where: { orderId },
      orderBy: { createdAt: "desc" },
    });

    return payments;
  }

  // Helper functions
  private buildVnpaySignData(params: Record<string, unknown>): string {
    for (const key of Object.keys(params)) {
      const value = params[key];
      if (typeof value !== "string" && typeof value !== "number") {
        throw new BadRequestException("Tham số VNPay không hợp lệ");
      }
    }
    return querystring.stringify(this.sortObject(params), { encode: false });
  }

  private sortObject(obj: any): any {
    const sorted: any = {};
    const keys = Object.keys(obj).sort();
    keys.forEach((key) => {
      sorted[key] = obj[key];
    });
    return sorted;
  }

  private formatDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    const seconds = String(date.getSeconds()).padStart(2, "0");
    return `${year}${month}${day}${hours}${minutes}${seconds}`;
  }
}
