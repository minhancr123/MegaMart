import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import * as crypto from "node:crypto";
import { PrismaService } from "src/prismaClient/prisma.service";

/**
 * Hóa đơn điện tử: provider LOCAL ký HMAC-SHA256 trên payload hóa đơn (dùng
 * cho chứng từ nội bộ có thể xác minh) và provider HTTP để nối nhà cung cấp
 * HĐĐT thật (Viettel/MISA/VNPT...) qua EINVOICE_API_URL + EINVOICE_API_KEY.
 * Việc ký số hợp pháp với cơ quan thuế cần cấu hình provider thật; LOCAL chỉ
 * là chữ ký toàn vẹn nội bộ, không thay thế chữ ký số hợp pháp.
 */
@Injectable()
export class EInvoiceService {
  constructor(private readonly prisma: PrismaService) {}

  private secret() {
    return (
      process.env.EINVOICE_SIGNING_SECRET ||
      process.env.JWT_SECRET ||
      "megamart-local-einvoice-dev-secret"
    );
  }

  private canonicalize(value: any): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map((v) => this.canonicalize(v)).join(",")}]`;
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${this.canonicalize(value[k])}`)
      .join(",")}}`;
  }

  private sign(payload: any) {
    const canonical = this.canonicalize(payload);
    const signedHash = crypto.createHash("sha256").update(canonical).digest("hex");
    const signature = crypto
      .createHmac("sha256", this.secret())
      .update(canonical)
      .digest("hex");
    return { signedHash, signature };
  }

  private async buildPayload(order: any) {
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
    const address = (order.shippingAddress as any) || {};
    return {
      version: "1.0",
      orderCode: order.code,
      orderStatus: order.status,
      issuedAt: new Date().toISOString(),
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
      lines,
      summary: {
        subtotal,
        discountTotal,
        taxTotal,
        shippingFee: Number(order.shippingFee || 0),
        total: Number(order.total || 0),
      },
    };
  }

  private async assertEligible(order: any) {
    const paid = (order.payments || []).some((p: any) =>
      ["PAID", "REFUNDED"].includes(String(p.status)),
    );
    const allowed = [
      "PAID",
      "CONFIRMED",
      "PROCESSING",
      "SHIPPING",
      "DELIVERED",
      "COMPLETED",
      "REFUNDED",
    ];
    if (!paid || !allowed.includes(String(order.status)))
      throw new BadRequestException(
        "Đơn chưa thanh toán hoặc chưa đủ điều kiện xuất hóa đơn điện tử",
      );
  }

  async issue(orderId: string, actorId?: string) {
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
        eInvoice: true,
      },
    });
    if (!order) throw new NotFoundException("Không tìm thấy đơn hàng");
    if (order.eInvoice?.status === "ISSUED") return order.eInvoice;
    await this.assertEligible(order);
    const settings = await this.prisma.settings.findFirst();
    const provider = String(
      settings?.eInvoiceProvider ||
        process.env.EINVOICE_PROVIDER ||
        "LOCAL",
    ).toUpperCase();
    const payload = await this.buildPayload(order);
    const { signedHash, signature } = this.sign(payload);
    let invoiceNumber = `EINV-${order.code.replace(/^ORD/, "")}`;
    let taxAuthorityCode: string | null = `LOCAL-${signedHash.slice(0, 12).toUpperCase()}`;
    let lookupUrl = `/api/orders/${order.id}/einvoice`;
    let status = "ISSUED";
    let finalPayload: any = payload;
    let finalSignature = signature;
    let finalHash = signedHash;

    if (provider === "HTTP") {
      const apiUrl = process.env.EINVOICE_API_URL;
      if (!apiUrl)
        throw new BadRequestException(
          "Chưa cấu hình EINVOICE_API_URL cho nhà cung cấp hóa đơn điện tử",
        );
      const res = await fetch(apiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(process.env.EINVOICE_API_KEY
            ? { Authorization: `Bearer ${process.env.EINVOICE_API_KEY}` }
            : {}),
          "X-Idempotency-Key": `einvoice-${order.id}`,
        },
        body: JSON.stringify({ payload, signedHash, signature }),
        signal: AbortSignal.timeout(15000),
      });
      const json: any = await res.json().catch(() => null);
      if (!res.ok || !json?.invoiceNumber) {
        await this.prisma.eInvoice.upsert({
          where: { orderId: order.id },
          create: {
            orderId: order.id,
            provider,
            invoiceNumber,
            status: "FAILED",
            payload: { request: payload, response: json } as any,
          },
          update: {
            provider,
            status: "FAILED",
            payload: { request: payload, response: json } as any,
          },
        });
        throw new BadRequestException(
          json?.message || "Nhà cung cấp hóa đơn điện tử từ chối yêu cầu",
        );
      }
      invoiceNumber = String(json.invoiceNumber);
      taxAuthorityCode = json.taxAuthorityCode
        ? String(json.taxAuthorityCode)
        : null;
      lookupUrl = json.lookupUrl ? String(json.lookupUrl) : lookupUrl;
      status = json.status ? String(json.status) : "ISSUED";
      finalSignature = json.signature ? String(json.signature) : signature;
      finalHash = json.signedHash ? String(json.signedHash) : signedHash;
      finalPayload = { request: payload, response: json } as any;
    }

    const record = await this.prisma.eInvoice.upsert({
      where: { orderId: order.id },
      create: {
        orderId: order.id,
        provider,
        invoiceNumber,
        status,
        taxAuthorityCode,
        lookupUrl,
        signedHash: finalHash,
        signature: finalSignature,
        payload: finalPayload as any,
        issuedAt: new Date(),
      },
      update: {
        provider,
        invoiceNumber,
        status,
        taxAuthorityCode,
        lookupUrl,
        signedHash: finalHash,
        signature: finalSignature,
        payload: finalPayload as any,
        issuedAt: new Date(),
      },
    });
    if (!order.invoiceNumber) {
      await this.prisma.order.update({
        where: { id: order.id },
        data: { invoiceNumber, invoiceIssuedAt: new Date() },
      });
    }
    return record;
  }

  async getForOrder(orderId: string) {
    const record: any = await this.prisma.eInvoice.findUnique({
      where: { orderId },
    });
    if (!record) return null;
    let verification: any = { valid: false, reason: "no-signature" };
    const rawPayload = record.payload?.request || record.payload;
    if (record.provider === "LOCAL" && rawPayload && record.signature) {
      const { signedHash, signature } = this.sign(rawPayload);
      verification = {
        valid:
          signature === record.signature &&
          (!record.signedHash || signedHash === record.signedHash),
        algorithm: "HMAC-SHA256",
        signedHash,
      };
    } else if (record.signedHash) {
      verification = {
        valid: record.status === "ISSUED",
        algorithm: "PROVIDER",
        signedHash: record.signedHash,
      };
    }
    return { ...record, verification };
  }
  async listAdmin(query: { status?: string } = {}) {
    const where: any = {};
    if (query.status && query.status !== "ALL") where.status = query.status;
    const rows = await this.prisma.eInvoice.findMany({
      where,
      include: {
        order: {
          select: {
            id: true,
            code: true,
            status: true,
            total: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return rows.map((r: any) => {
      let verified = false;
      if (r.provider === "LOCAL" && r.payload && r.signature) {
        const raw = r.payload?.request || r.payload;
        try {
          const sig = this.sign(raw).signature;
          verified = sig === r.signature;
        } catch {}
      } else if (r.signedHash) {
        verified = r.status === "ISSUED";
      }
      return {
        id: r.id,
        orderId: r.orderId,
        order: r.order,
        provider: r.provider,
        invoiceNumber: r.invoiceNumber,
        status: r.status,
        taxAuthorityCode: r.taxAuthorityCode,
        lookupUrl: r.lookupUrl,
        signedHash: r.signedHash,
        issuedAt: r.issuedAt,
        createdAt: r.createdAt,
        verified,
      };
    });
  }

}
