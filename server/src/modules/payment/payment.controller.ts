import type { RawBodyRequest } from "@nestjs/common";
import {
  UseGuards,
  UnauthorizedException,
  ServiceUnavailableException,
  BadRequestException,
} from "@nestjs/common";
import { JwtAuthGuard } from "src/guards/jwt-auth.guard";
import { AdminGuard } from "src/guards/admin.guard";
import { WebhookInboxService } from "../webhook-inbox/webhook-inbox.service";
import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Query,
  Req,
  Res,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { ApiTags, ApiOperation, ApiResponse } from "@nestjs/swagger";
import { PaymentService } from "./payment.service";
import type { Request } from "express";
import * as crypto from "crypto";
import { SkipThrottle } from "@nestjs/throttler";

@ApiTags("payment")
@Controller("payment")
export class PaymentController {
  constructor(
    private readonly paymentService: PaymentService,
    private readonly inbox: WebhookInboxService,
  ) {}

  @Post("momo/:orderId")
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "Tạo giao dịch MoMo QR (payUrl/qrCodeUrl)" })
  async createMoMoPayment(@Param("orderId") orderId: string, @Req() req: Request) {
    try {
      await this.paymentService.assertOrderAccess(orderId, (req as any).user);
      const data = await this.paymentService.createMoMoPayment(orderId);
      return { success: true, data, message: "Tạo giao dịch MoMo thành công" };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new HttpException(
        {
          success: false,
          message: (error as Error).message || "Lỗi tạo giao dịch MoMo",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  @SkipThrottle()
  @Post("momo-ipn")
  @ApiOperation({ summary: "MoMo IPN callback" })
  async momoIpn(@Body() body: any) {
    return this.paymentService.handleMoMoIpn(body || {});
  }

  @Post("vnpay/:orderId")
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "Create VNPay payment URL" })
  @ApiResponse({ status: 200, description: "Payment URL created successfully" })
  async createVNPayPayment(
    @Param("orderId") orderId: string,
    @Req() req: Request,
  ) {
    try {
      await this.paymentService.assertOrderAccess(orderId, (req as any).user);
      const ipAddr =
        (req.headers["x-forwarded-for"] as string) ||
        req.socket.remoteAddress ||
        "127.0.0.1";
      const paymentUrl = await this.paymentService.createVNPayPaymentUrl(
        orderId,
        ipAddr,
      );

      return {
        success: true,
        data: { paymentUrl },
        message: "Tạo URL thanh toán thành công",
      };
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      throw new HttpException(
        {
          success: false,
          message: "Lỗi khi tạo URL thanh toán",
          detail: error.message,
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @Get("vnpay-return")
  @ApiOperation({ summary: "VNPay payment callback" })
  @ApiResponse({ status: 200, description: "Payment processed successfully" })
  async vnpayReturn(@Query() query: any) {
    try {
      const result = await this.paymentService.handleVNPayCallback(query);
      return result;
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      throw new HttpException(
        {
          success: false,
          message: "Lỗi khi xử lý callback thanh toán",
          detail: error.message,
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @SkipThrottle()
  @Get("vnpay-ipn")
  @ApiOperation({
    summary:
      "VNPay IPN server-to-server (VNPay gọi ngay sau thanh toán, không phụ thuộc user redirect)",
  })
  async vnpayIpn(@Query() query: any, @Body() body: any, @Res() res: any) {
    // VNPay gửi params qua query (GET) hoặc body tùy cấu hình; gộp cả 2.
    // handleVNPayCallback đã idempotent qua FINALIZED_STATUSES nên IPN retry an toàn.
    const params =
      query && Object.keys(query).length > 0
        ? query
        : body && typeof body === "object"
          ? body
          : {};
    try {
      // Checksum đúng + đã ghi nhận kết quả (kể cả thanh toán thất bại) -> 00
      // để VNPay không retry. Chỉ sai chữ ký mới 97, không thấy đơn mới 01.
      await this.paymentService.handleVNPayCallback({
        ...params,
      });
      return res.status(HttpStatus.OK).json({
        RspCode: "00",
        Message: "Confirm Success",
      });
    } catch (error) {
      const msg = (error as Error)?.message || "Unknown error";
      const status =
        error instanceof HttpException ? error.getStatus() : undefined;
      if (msg.includes("Chữ ký"))
        return res
          .status(HttpStatus.OK)
          .json({ RspCode: "97", Message: "Invalid checksum" });
      if (status === HttpStatus.NOT_FOUND || msg.includes("Không tìm thấy đơn"))
        return res
          .status(HttpStatus.OK)
          .json({ RspCode: "01", Message: "Order not found" });
      return res.status(HttpStatus.OK).json({ RspCode: "99", Message: msg });
    }
  }

  @SkipThrottle()
  @Post("vnpay-ipn")
  async vnpayIpnPost(@Query() query: any, @Body() body: any, @Res() res: any) {
    return this.vnpayIpn(query, body, res);
  }

  @Post("cod/:orderId")
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "Process COD payment" })
  @ApiResponse({
    status: 200,
    description: "COD payment processed successfully",
  })
  async processCOD(@Param("orderId") orderId: string, @Req() req: Request) {
    try {
      await this.paymentService.assertOrderAccess(orderId, (req as any).user);
      const result = await this.paymentService.processCODPayment(orderId);
      return result;
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      throw new HttpException(
        {
          success: false,
          message: "Lỗi khi xử lý thanh toán COD",
          detail: error.message,
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @SkipThrottle()
  @Post("webhook")
  @ApiOperation({ summary: "Handle bank transfer webhook" })
  @ApiResponse({ status: 200, description: "Webhook received successfully" })
  async handleWebhook(
    @Body() data: any,
    @Req() req: RawBodyRequest<Request>,
    @Res() res: any,
  ) {
    const secret = process.env.SEPAY_WEBHOOK_SECRET;
    const key = process.env.SEPAY_API_KEY;
    const same = (a: string, b: string) =>
      Buffer.byteLength(a) === Buffer.byteLength(b) &&
      crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
    if (secret) {
      const signature = String(req.headers["x-sepay-signature"] || "");
      const timestamp = String(req.headers["x-sepay-timestamp"] || "");
      if (
        !req.rawBody ||
        !/^\d+$/.test(timestamp) ||
        Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
      )
        throw new UnauthorizedException("Webhook thiếu chữ ký hoặc đã hết hạn");
      const expected =
        "sha256=" +
        crypto
          .createHmac("sha256", secret)
          .update(timestamp + ".")
          .update(req.rawBody)
          .digest("hex");
      if (!same(signature, expected))
        throw new UnauthorizedException("Chữ ký webhook không hợp lệ");
    } else if (key) {
      if (!same(String(req.headers.authorization || ""), `Apikey ${key}`))
        throw new UnauthorizedException("Webhook chưa xác thực");
    } else {
      throw new ServiceUnavailableException(
        "Kênh webhook chưa cấu hình xác thực",
      );
    }
    if (!process.env.SEPAY_ACCOUNT_NUMBER)
      throw new ServiceUnavailableException("Chưa cấu hình tài khoản nhận");
    if (
      !data ||
      typeof data !== "object" ||
      !Object.keys(data).length ||
      data.test === true ||
      data.is_test === true
    )
      throw new BadRequestException(
        "Không nhận giao dịch thử ở kênh thanh toán",
      );
    const eventKey = crypto
      .createHash("sha256")
      .update(req.rawBody || JSON.stringify(data))
      .digest("hex");
    await this.inbox.enqueue("SEPAY", eventKey, data);
    return res.status(HttpStatus.OK).json({ success: true });
  }

  @Get("refund-channels")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({ summary: "Trạng thái cấu hình các kênh hoàn tiền" })
  async refundChannels() {
    return {
      success: true,
      data: await this.paymentService.getRefundChannels(),
    };
  }

  @Post("refund-channels/:code")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({ summary: "Bật/tắt runtime kênh hoàn tiền (không đổi secret)" })
  async setRefundChannel(
    @Param("code") code: string,
    @Body() body: { enabled: boolean },
    @Req() req: Request,
  ) {
    const data = await this.paymentService.setRefundChannelEnabled(
      String(code || "").toUpperCase(),
      !!body?.enabled,
      (req as any).user?.userId || (req as any).user?.sub,
    );
    return { success: true, data, message: "Đã cập nhật kênh hoàn tiền" };
  }

  @Get("reconciliation")
  @UseGuards(JwtAuthGuard, AdminGuard)
  reconciliation() {
    return this.paymentService.listReconciliation();
  }

  @Post("reconciliation/:receiptId/resolve")
  @UseGuards(JwtAuthGuard, AdminGuard)
  resolveReceipt(
    @Param("receiptId") id: string,
    @Body() body: { note: string },
    @Req() req: Request,
  ) {
    return this.paymentService.resolveReceipt(
      id,
      body.note,
      (req as any).user.userId,
    );
  }

  /** Admin: danh sách chứng từ đối soát COD gộp (carrier trả nhiều kiện). */
  @Get("cod-remittances")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({ summary: "Danh sách chứng từ carrier trả tiền COD gộp" })
  listCodRemittances(
    @Query("search") search?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("status") status?: string,
  ) {
    return this.paymentService.listCodRemittances({
      search,
      from,
      to,
      status,
    });
  }

  @Get("cod-remittances/:id")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({ summary: "Chi tiết chứng từ COD gộp" })
  getCodRemittance(@Param("id") id: string) {
    return this.paymentService.getCodRemittance(id);
  }

  @Post("cod-remittances/:id/reverse")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({ summary: "Hủy/điều chỉnh chứng từ COD gộp" })
  reverseCodRemittance(
    @Param("id") id: string,
    @Body() body: { reason: string },
    @Req() req: Request,
  ) {
    return this.paymentService.reverseCodRemittance(
      id,
      body?.reason || "",
      (req as any).user?.userId || (req as any).user?.sub || "ADMIN",
    );
  }

  @Post("cod-remittances")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({
    summary: "Đối soát một khoản carrier trả gộp nhiều kiện/đơn COD",
  })
  createCodRemittance(
    @Body()
    body: {
      reference: string;
      amount: number;
      shipmentIds?: string[];
      orderId?: string;
      note?: string;
    },
    @Req() req: Request,
  ) {
    return this.paymentService.createCodRemittance(
      body || ({} as any),
      (req as any).user?.userId || (req as any).user?.sub || "ADMIN",
    );
  }

  @Post(":paymentId/settle-cod")
  @UseGuards(JwtAuthGuard, AdminGuard)
  settleCod(
    @Param("paymentId") id: string,
    @Body() body: { amount: number; reference: string },
    @Req() req: Request,
  ) {
    return this.paymentService.settleCod(
      id,
      body.amount,
      body.reference,
      (req as any).user.userId,
    );
  }

  @Post("order/:orderId/shipments/:shipmentId/settle-cod")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiOperation({ summary: "Đối soát COD theo từng kiện hàng" })
  settleShipmentCod(
    @Param("orderId") orderId: string,
    @Param("shipmentId") shipmentId: string,
    @Body() body: { amount: number; reference: string },
    @Req() req: Request,
  ) {
    return this.paymentService.settleShipmentCod(
      orderId,
      shipmentId,
      body.amount,
      body.reference,
      (req as any).user.userId,
    );
  }

  @Get("order/:orderId")
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "Get payment by order ID" })
  @ApiResponse({ status: 200, description: "Payment retrieved successfully" })
  async getPaymentByOrderId(
    @Param("orderId") orderId: string,
    @Req() req: Request,
  ) {
    try {
      await this.paymentService.assertOrderAccess(orderId, (req as any).user);
      const payments = await this.paymentService.getPaymentByOrderId(orderId);
      return {
        success: true,
        data: payments,
        message: "Lấy thông tin thanh toán thành công",
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new HttpException(
        {
          success: false,
          message: "Lỗi khi lấy thông tin thanh toán",
          detail: error.message,
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
